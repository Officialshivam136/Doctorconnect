import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:net";
import { once } from "node:events";
import { DeleteObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ClamAvScanner, MockScanner, TEST_MALWARE_MARKER, sniffDocumentType, type MalwareScanner } from "../src/adapters/scanner.js";
import { MAX_DOC_BYTES, MockStorage, S3Storage } from "../src/adapters/storage.js";
import { PDF_BYTES, makeHarness, seedUser } from "./helpers.js";
import { mint } from "./engine-fixtures.js";

// ───────────── A protocol-faithful fake clamd ─────────────
type Seen = { command: string; chunks: number[]; payload: Buffer };
function fakeClamd(reply: (p: Buffer) => string | null) {
  const seen: Seen[] = [];
  const server: Server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    let command: string | null = null;
    const chunks: number[] = [];
    const payload: Buffer[] = [];
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d as Buffer]);
      if (command === null) {
        const nul = buf.indexOf(0);
        if (nul < 0) return;
        command = buf.subarray(0, nul).toString();
        buf = buf.subarray(nul + 1);
      }
      for (;;) {
        if (buf.length < 4) return;
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          const all = Buffer.concat(payload);
          seen.push({ command: command!, chunks, payload: all });
          const answer = reply(all);
          if (answer !== null) sock.end(answer + "\0");
          return;
        }
        if (buf.length < 4 + len) return;
        chunks.push(len);
        payload.push(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
      }
    });
    sock.on("error", () => undefined);
  });
  return { server, seen, listen: async () => { server.listen(0, "127.0.0.1"); await once(server, "listening"); return (server.address() as { port: number }).port; } };
}

describe("ClamAvScanner speaks the clamd INSTREAM protocol", () => {
  const clamd = fakeClamd((p) => (p.includes(TEST_MALWARE_MARKER) ? "stream: Test.Signature FOUND" : p.includes("OVERLIMIT") ? "INSTREAM size limit exceeded. ERROR" : "stream: OK"));
  let port = 0;
  beforeAll(async () => { port = await clamd.listen(); });
  afterAll(() => new Promise<void>((r) => clamd.server.close(() => r())));

  it("sends zINSTREAM, length-prefixed chunks and a terminating zero chunk; reports clean files", async () => {
    const content = Buffer.alloc(3500, 7);
    const v = await new ClamAvScanner({ host: "127.0.0.1", port, chunkBytes: 1000 }).scan(content);
    expect(v).toEqual({ verdict: "CLEAN" });
    const s = clamd.seen.at(-1)!;
    expect(s.command).toBe("zINSTREAM");
    expect(s.chunks).toEqual([1000, 1000, 1000, 500]);
    expect(s.payload.equals(content)).toBe(true);
  });

  it("reports infections with the signature name", async () => {
    const v = await new ClamAvScanner({ host: "127.0.0.1", port }).scan(Buffer.from(`xx ${TEST_MALWARE_MARKER} yy`));
    expect(v).toEqual({ verdict: "INFECTED", signature: "Test.Signature" });
  });

  it("treats scanner errors as failures, never as clean", async () => {
    await expect(new ClamAvScanner({ host: "127.0.0.1", port }).scan(Buffer.from("OVERLIMIT"))).rejects.toThrow(/could not scan/);
  });

  it("fails when clamd is unreachable, times out, or the file is over the size limit", async () => {
    const dead = createServer();
    dead.listen(0, "127.0.0.1"); await once(dead, "listening");
    const deadPort = (dead.address() as { port: number }).port;
    await new Promise<void>((r) => dead.close(() => r()));
    await expect(new ClamAvScanner({ host: "127.0.0.1", port: deadPort }).scan(Buffer.from("x"))).rejects.toThrow(/unreachable/);

    const silent = fakeClamd(() => null); // reads everything, never answers
    const silentPort = await silent.listen();
    await expect(new ClamAvScanner({ host: "127.0.0.1", port: silentPort, timeoutMs: 300 }).scan(Buffer.from("x"))).rejects.toThrow(/timed out/);
    await new Promise<void>((r) => silent.server.close(() => r()));

    await expect(new ClamAvScanner({ host: "127.0.0.1", port }).scan(Buffer.alloc(MAX_DOC_BYTES + 1))).rejects.toThrow(/size limit/);
  });
});

describe("content sniffing", () => {
  it("recognises PDF, PNG and JPEG by their bytes", () => {
    expect(sniffDocumentType(PDF_BYTES)).toBe("application/pdf");
    expect(sniffDocumentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(sniffDocumentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  });
  it.each([["HTML", "<html><script>alert(1)</script>"], ["a Windows executable", "MZ\x90\x00"], ["a GIF", "GIF89a"], ["an SVG", "<svg xmlns="], ["empty", ""]])("rejects %s", (_n, body) => {
    expect(sniffDocumentType(Buffer.from(body, "latin1"))).toBeNull();
  });
});

describe("S3Storage read and remove (against a fake client; not a live bucket)", () => {
  const sent: object[] = [];
  const body = (b: Buffer) => ({ transformToByteArray: async () => new Uint8Array(b) });
  const client = (impl: (cmd: unknown) => unknown) => ({ send: async (cmd: unknown) => { sent.push(cmd as object); return impl(cmd); } }) as unknown as S3Client;

  it("reads an object, maps a missing one to null, and refuses oversize objects", async () => {
    const ok = new S3Storage({ bucket: "b", region: "ap-south-1", client: client(() => ({ Body: body(PDF_BYTES), ContentLength: PDF_BYTES.length })) });
    expect((await ok.read("k", 1000))!.equals(PDF_BYTES)).toBe(true);
    expect(sent.at(-1)).toBeInstanceOf(GetObjectCommand);
    const missing = new S3Storage({ bucket: "b", region: "ap-south-1", client: client(() => { throw Object.assign(new Error("nope"), { name: "NoSuchKey" }); }) });
    expect(await missing.read("k", 1000)).toBeNull();
    const big = new S3Storage({ bucket: "b", region: "ap-south-1", client: client(() => ({ Body: body(Buffer.alloc(10)), ContentLength: 99_999 })) });
    await expect(big.read("k", 1000)).rejects.toThrow(/too large/);
    const broken = new S3Storage({ bucket: "b", region: "ap-south-1", client: client(() => { throw Object.assign(new Error("denied"), { name: "AccessDenied" }); }) });
    await expect(broken.read("k", 1000)).rejects.toThrow(/denied/); // real errors are not disguised as "missing"
  });

  it("deletes objects from the right bucket", async () => {
    await new S3Storage({ bucket: "dc-private", region: "ap-south-1", client: client(() => ({})) }).remove("credentials/x/y.pdf");
    const cmd = sent.at(-1) as DeleteObjectCommand;
    expect(cmd).toBeInstanceOf(DeleteObjectCommand);
    expect(cmd.input).toEqual({ Bucket: "dc-private", Key: "credentials/x/y.pdf" });
  });
});

// ───────────── The pipeline through the API ─────────────
class SwitchableScanner implements MalwareScanner {
  down = false;
  private real = new MockScanner();
  async scan(c: Buffer) { if (this.down) throw new Error("scanner offline"); return this.real.scan(c); }
}

describe("credential upload pipeline", () => {
  const scanner = new SwitchableScanner();
  const storage = new MockStorage();
  const h = makeHarness({}, { scanner, storage });
  afterAll(() => h.close());
  const auth = (b: string) => ({ Authorization: b });

  beforeAll(async () => { await h.prisma.specialization.upsert({ where: { slug: "general-physician" }, update: {}, create: { slug: "general-physician", nameEn: "General Physician" } }); });

  async function newDoctor() {
    const { user } = await seedUser(h.prisma, "DOCTOR");
    const bearer = await mint(h, user.id, "DOCTOR");
    const p = await h.api().post("/api/v1/doctors/me").set(auth(bearer)).send({ displayName: "Dr. Scan Test", yearsExperience: 3, languages: ["en"], consultationFeePaise: 1000, specializationSlugs: ["general-physician"] });
    return { bearer, user, doctorId: p.body.data.id as string };
  }
  async function upload(bearer: string, content: Buffer | string | null) {
    const up = await h.api().post("/api/v1/doctors/me/credentials/upload-url").set(auth(bearer)).send({ filename: "reg.pdf", contentType: "application/pdf" });
    if (content !== null) storage.put(up.body.data.key, content);
    return up.body.data.key as string;
  }
  const attach = (bearer: string, key: string) =>
    h.api().post("/api/v1/doctors/me/credentials").set(auth(bearer)).send({ type: "MEDICAL_REGISTRATION", registrationNo: "FICT-777", issuingBody: "Fictional Council", documentKey: key });

  it("a clean document is attached as CLEAN", async () => {
    const d = await newDoctor();
    const r = await attach(d.bearer, await upload(d.bearer, PDF_BYTES));
    expect(r.status).toBe(201);
    expect(r.body.data.scanStatus).toBe("CLEAN");
  });

  it("an infected document is refused, deleted from storage and recorded", async () => {
    const d = await newDoctor();
    const key = await upload(d.bearer, Buffer.concat([PDF_BYTES, Buffer.from(TEST_MALWARE_MARKER)]));
    const r = await attach(d.bearer, key);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe("UPLOAD_REJECTED");
    expect(storage.objects.has(key)).toBe(false);
    expect(await h.prisma.doctorCredential.count({ where: { doctorId: d.doctorId } })).toBe(0);
    expect(await h.prisma.auditLog.count({ where: { action: "doctor.credential_malware_blocked", actorId: d.user.id } })).toBe(1);
  });

  it("a file that is not really a PDF/JPEG/PNG is refused whatever its name or declared type", async () => {
    const d = await newDoctor();
    const key = await upload(d.bearer, "<html><script>steal()</script></html>");
    const r = await attach(d.bearer, key);
    expect(r.body.error.code).toBe("UPLOAD_REJECTED");
    expect(storage.objects.has(key)).toBe(false);
  });

  it("attaching something that was never uploaded (or is empty) is refused", async () => {
    const d = await newDoctor();
    expect((await attach(d.bearer, await upload(d.bearer, null))).body.error.code).toBe("UPLOAD_NOT_FOUND");
    expect((await attach(d.bearer, await upload(d.bearer, ""))).body.error.code).toBe("UPLOAD_NOT_FOUND");
    expect(await h.prisma.doctorCredential.count({ where: { doctorId: d.doctorId } })).toBe(0);
  });

  it("an oversize file is refused", async () => {
    const d = await newDoctor();
    const key = await upload(d.bearer, Buffer.concat([PDF_BYTES, Buffer.alloc(MAX_DOC_BYTES)]));
    expect((await attach(d.bearer, key)).body.error.code).toBe("UPLOAD_REJECTED");
  });

  it("a scanner outage is never treated as clean: the credential waits as ERROR, blocks submission and review, and can be re-scanned", async () => {
    const d = await newDoctor();
    await h.api().post("/api/v1/doctors/me/clinics").set(auth(d.bearer)).send({ name: "Scan Clinic", addressLine: "Fictional Road", locality: "Sector 18", city: "Noida", state: "Uttar Pradesh", pincode: "201301" });
    scanner.down = true;
    const key = await upload(d.bearer, PDF_BYTES);
    const r = await attach(d.bearer, key);
    expect(r.status).toBe(201);
    expect(r.body.data.scanStatus).toBe("ERROR");
    const credId = r.body.data.id as string;

    const submit = await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer));
    expect(submit.status).toBe(422);
    expect(submit.body.error.details.missing).toEqual(["a medical registration that has passed the security scan"]);

    const adminBearer = await mint(h, (await seedUser(h.prisma, "PLATFORM_ADMIN")).user.id, "PLATFORM_ADMIN");
    const packet = await h.api().get(`/api/v1/admin/doctors/${d.doctorId}`).set(auth(adminBearer));
    expect(packet.body.data.credentials[0]).toMatchObject({ scanStatus: "ERROR", downloadUrl: null });

    expect((await h.api().post(`/api/v1/doctors/me/credentials/${credId}/rescan`).set(auth(d.bearer))).body.data.scanStatus).toBe("ERROR"); // still down
    scanner.down = false;
    const fixed = await h.api().post(`/api/v1/doctors/me/credentials/${credId}/rescan`).set(auth(d.bearer));
    expect(fixed.body.data.scanStatus).toBe("CLEAN");
    expect((await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer))).status).toBe(200);
    const after = await h.api().get(`/api/v1/admin/doctors/${d.doctorId}`).set(auth(adminBearer));
    expect(after.body.data.credentials[0].downloadUrl).toMatch(/^https:\/\//);
  });

  it("a re-scan that finds malware (or a vanished file) deletes the credential", async () => {
    const d = await newDoctor();
    scanner.down = true;
    const key = await upload(d.bearer, PDF_BYTES);
    const credId = (await attach(d.bearer, key)).body.data.id as string;
    scanner.down = false;
    storage.put(key, Buffer.concat([PDF_BYTES, Buffer.from(TEST_MALWARE_MARKER)])); // swapped after upload
    const r = await h.api().post(`/api/v1/doctors/me/credentials/${credId}/rescan`).set(auth(d.bearer));
    expect(r.body.error.code).toBe("UPLOAD_REJECTED");
    expect(await h.prisma.doctorCredential.count({ where: { id: credId } })).toBe(0);
    expect(storage.objects.has(key)).toBe(false);

    scanner.down = true;
    const key2 = await upload(d.bearer, PDF_BYTES);
    const id2 = (await attach(d.bearer, key2)).body.data.id as string;
    storage.objects.delete(key2);
    const gone = await h.api().post(`/api/v1/doctors/me/credentials/${id2}/rescan`).set(auth(d.bearer));
    expect(gone.body.error.code).toBe("UPLOAD_NOT_FOUND");
    scanner.down = false;
  });

  it("only the owner can re-scan; removing a credential also deletes the stored file", async () => {
    const a = await newDoctor(), b = await newDoctor();
    const key = await upload(a.bearer, PDF_BYTES);
    const id = (await attach(a.bearer, key)).body.data.id as string;
    expect((await h.api().post(`/api/v1/doctors/me/credentials/${id}/rescan`).set(auth(b.bearer))).status).toBe(404);
    expect((await h.api().delete(`/api/v1/doctors/me/credentials/${id}`).set(auth(a.bearer))).status).toBe(200);
    expect(storage.objects.has(key)).toBe(false);
  });
});

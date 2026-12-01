import { connect } from "node:net";
import { MAX_DOC_BYTES } from "./storage.js";

export type ScanVerdict = { verdict: "CLEAN" } | { verdict: "INFECTED"; signature: string };

/**
 * Malware scanning boundary. scan() resolves with a verdict, or REJECTS when the scanner could not decide
 * (unreachable, timed out, protocol error). A failure to scan must never be treated as "clean".
 */
export interface MalwareScanner {
  scan(content: Buffer): Promise<ScanVerdict>;
}

/** The harmless marker the development scanner treats as malware, so the rejection path can be exercised. */
export const TEST_MALWARE_MARKER = "DC-TEST-MALWARE-MARKER";

/** Development/test only (refused in production). Performs no real scanning. */
export class MockScanner implements MalwareScanner {
  async scan(content: Buffer): Promise<ScanVerdict> {
    return content.includes(TEST_MALWARE_MARKER) ? { verdict: "INFECTED", signature: "DC.Test.Marker" } : { verdict: "CLEAN" };
  }
}

/**
 * ClamAV over clamd's INSTREAM protocol: send "zINSTREAM\0", then the data as chunks each prefixed with a 4-byte
 * big-endian length, then a zero-length chunk; clamd answers "stream: OK", "stream: <name> FOUND" or "... ERROR".
 * Tested against a protocol-faithful fake server; NOT yet run against a real clamd.
 */
export class ClamAvScanner implements MalwareScanner {
  constructor(private opts: { host: string; port: number; timeoutMs?: number; chunkBytes?: number }) {}

  scan(content: Buffer): Promise<ScanVerdict> {
    if (content.length > MAX_DOC_BYTES) return Promise.reject(new Error("Document exceeds the scan size limit"));
    const chunk = this.opts.chunkBytes ?? 64 * 1024;
    return new Promise((resolve, reject) => {
      let answer = "";
      let settled = false;
      const done = (fn: () => void) => { if (!settled) { settled = true; socket.destroy(); fn(); } };
      const socket = connect({ host: this.opts.host, port: this.opts.port });
      socket.setTimeout(this.opts.timeoutMs ?? 30_000, () => done(() => reject(new Error("ClamAV scan timed out"))));
      socket.on("error", (e) => done(() => reject(new Error(`ClamAV unreachable: ${e.message}`))));
      socket.on("data", (d) => { answer += d.toString("utf8"); });
      socket.on("end", () => done(() => {
        const text = answer.replace(/\0/g, "").trim();
        if (/^stream: OK$/.test(text)) return resolve({ verdict: "CLEAN" });
        const found = /^stream: (.+) FOUND$/.exec(text);
        if (found) return resolve({ verdict: "INFECTED", signature: found[1]! });
        reject(new Error(`ClamAV could not scan the document: ${text.slice(0, 120) || "empty response"}`));
      }));
      socket.on("connect", () => {
        socket.write("zINSTREAM\0");
        for (let i = 0; i < content.length; i += chunk) {
          const part = content.subarray(i, i + chunk);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4)); // zero-length chunk terminates the stream
      });
    });
  }
}

/** The document types the platform accepts, recognised by content, not by what the client claimed. */
export function sniffDocumentType(head: Buffer): "application/pdf" | "image/png" | "image/jpeg" | null {
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  return null;
}

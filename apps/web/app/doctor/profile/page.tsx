"use client";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiRequestError, del, patch, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { paiseToInput, rupees, toPaise } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Clinic, Credential, DoctorMe, Specialization, UploadTicket } from "@/lib/types";
import { Alert, Badge, Button, Card, CheckField, EmptyState, Modal, PageTitle, Section, SelectField, Skeleton, TextAreaField, TextField, useToast } from "@/components/ui";

const LANGS = [["en", "English"], ["hi", "Hindi"], ["pa", "Punjabi"], ["ur", "Urdu"], ["bn", "Bengali"], ["mr", "Marathi"], ["gu", "Gujarati"], ["ta", "Tamil"], ["te", "Telugu"], ["kn", "Kannada"], ["ml", "Malayalam"]] as const;
const CRED_TYPES = [["MEDICAL_REGISTRATION", "Medical registration certificate"], ["DEGREE", "Degree certificate"], ["IDENTITY_PROOF", "Identity proof"], ["OTHER", "Other"]] as const;
const STATUS_TONE = { VERIFIED: "success", SUBMITTED: "info", UNDER_REVIEW: "info", DRAFT: "neutral", REJECTED: "danger", SUSPENDED: "danger" } as const;

type Form = { displayName: string; bio: string; yearsExperience: string; languages: string[]; fee: string; offersOnline: boolean; onlineFee: string; payAtClinicEnabled: boolean; bookingMode: "INSTANT" | "REQUEST"; specializationSlugs: string[] };
const empty: Form = { displayName: "", bio: "", yearsExperience: "0", languages: ["en"], fee: "", offersOnline: false, onlineFee: "", payAtClinicEnabled: true, bookingMode: "REQUEST", specializationSlugs: [] };
const specSlugs = (m: DoctorMe) => (m.specializations as { specialization?: { slug: string }; slug?: string }[]).map((s) => s.specialization?.slug ?? s.slug ?? "");
const fromMe = (m: DoctorMe): Form => ({ displayName: m.displayName, bio: m.bio ?? "", yearsExperience: String(m.yearsExperience), languages: m.languages, fee: paiseToInput(m.consultationFeePaise), offersOnline: m.offersOnline, onlineFee: m.onlineFeePaise != null ? paiseToInput(m.onlineFeePaise) : "", payAtClinicEnabled: m.payAtClinicEnabled, bookingMode: m.bookingMode, specializationSlugs: specSlugs(m) });

function ProfileForm({ me, specs }: { me: DoctorMe | null; specs: Specialization[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState<Form>(me ? fromMe(me) : empty);
  const [confirmRe, setConfirmRe] = useState(false);
  const fee = toPaise(f.fee), onlineFee = f.onlineFee.trim() ? toPaise(f.onlineFee) : null;
  const years = Number(f.yearsExperience);
  const problems = [
    f.displayName.trim().length < 3 && "Enter your name as patients should see it (at least 3 characters).",
    fee === null && "Enter your consultation fee in rupees, for example 500.",
    f.offersOnline && onlineFee === null && "Enter the online consultation fee, or turn online consultations off.",
    (!Number.isInteger(years) || years < 0 || years > 70) && "Years of experience must be between 0 and 70.",
    f.specializationSlugs.length === 0 && "Choose at least one specialization.",
    f.languages.length === 0 && "Choose at least one language.",
  ].filter(Boolean) as string[];
  const body = (): Record<string, unknown> => ({ displayName: f.displayName.trim(), ...(f.bio.trim() && { bio: f.bio.trim() }), yearsExperience: years, languages: f.languages, consultationFeePaise: fee, onlineFeePaise: f.offersOnline ? onlineFee : null, offersOnline: f.offersOnline, payAtClinicEnabled: f.payAtClinicEnabled, bookingMode: f.bookingMode, specializationSlugs: f.specializationSlugs });
  const save = useMutation({
    mutationFn: (reverify: boolean) => me ? patch<DoctorMe>("/doctors/me", { ...body(), ...(reverify && { confirmReverification: true }) }) : post<DoctorMe>("/doctors/me", body()),
    onSuccess: async () => { setConfirmRe(false); toast("Profile saved"); await qc.invalidateQueries({ queryKey: ["doctor-me"] }); },
    onError: (e) => { if (e instanceof ApiRequestError && e.code === "REVERIFICATION_REQUIRED") setConfirmRe(true); },
  });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const toggle = (k: "languages" | "specializationSlugs", v: string) => set(k, f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v]);

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(false); }} noValidate>
      <TextField label="Name shown to patients" value={f.displayName} onChange={(e) => set("displayName", e.target.value)} hint="For example: Dr. Asha Verma" required />
      <TextAreaField label="About you" value={f.bio} maxLength={2000} onChange={(e) => set("bio", e.target.value)} hint="Optional. Your training and the conditions you treat. Do not claim anything you cannot show documents for." />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Years of experience" type="number" min={0} max={70} value={f.yearsExperience} onChange={(e) => set("yearsExperience", e.target.value)} />
        <TextField label="Consultation fee (₹)" inputMode="decimal" value={f.fee} onChange={(e) => set("fee", e.target.value)} error={f.fee && fee === null ? "Use digits, for example 500 or 499.50" : undefined} />
      </div>
      <fieldset><legend className="mb-1 text-sm font-medium">Specializations</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">{specs.map((s) => <CheckField key={s.slug} label={s.nameEn} checked={f.specializationSlugs.includes(s.slug)} onChange={() => toggle("specializationSlugs", s.slug)} />)}</div></fieldset>
      <fieldset><legend className="mb-1 text-sm font-medium">Languages you consult in</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">{LANGS.map(([c, n]) => <CheckField key={c} label={n} checked={f.languages.includes(c)} onChange={() => toggle("languages", c)} />)}</div></fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="How bookings work" value={f.bookingMode} onChange={(e) => set("bookingMode", e.target.value as Form["bookingMode"])}><option value="REQUEST">I approve each request</option><option value="INSTANT">Confirm instantly</option></SelectField>
        <CheckField className="self-end" label="Patients may pay at the clinic" checked={f.payAtClinicEnabled} onChange={(e) => set("payAtClinicEnabled", e.target.checked)} />
      </div>
      <CheckField label="I offer online consultations" checked={f.offersOnline} onChange={(e) => set("offersOnline", e.target.checked)} hint="Video consultations arrive in a later release; you can switch this on now so patients can book." />
      {f.offersOnline && <TextField label="Online consultation fee (₹)" inputMode="decimal" value={f.onlineFee} onChange={(e) => set("onlineFee", e.target.value)} error={f.onlineFee && onlineFee === null ? "Use digits, for example 300" : undefined} />}
      {save.error && !confirmRe && <Alert tone="danger">{friendlyError(save.error, tEn)}</Alert>}
      {problems.length > 0 && me === null && <ul className="list-disc pl-5 text-sm text-muted">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <Button type="submit" loading={save.isPending && !confirmRe} disabled={problems.length > 0}>{me ? "Save changes" : "Create profile"}</Button>
      <Modal open={confirmRe} onClose={() => setConfirmRe(false)} title="This change needs a new review">
        <p className="text-sm">Changing your name or specializations on an approved profile sends it back for review. Patients can still keep appointments they already booked, but new bookings pause until it is approved again.</p>
        <div className="mt-4 flex justify-end gap-2"><Button variant="secondary" onClick={() => setConfirmRe(false)}>Keep my current details</Button><Button loading={save.isPending} onClick={() => save.mutate(true)}>Save and resubmit for review</Button></div>
      </Modal>
    </form>
  );
}

function Locations({ me }: { me: DoctorMe }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [c, setC] = useState({ name: "", addressLine: "", locality: "", city: "Noida", state: "Uttar Pradesh", pincode: "", phone: "" });
  const add = useMutation({ mutationFn: () => post<Clinic>("/doctors/me/clinics", { ...c, ...(c.phone.trim() ? {} : { phone: undefined }) }), onSuccess: async () => { setOpen(false); toast("Location added"); await qc.invalidateQueries({ queryKey: ["doctor-me"] }); } });
  const valid = c.name.trim().length >= 2 && c.addressLine.trim().length >= 3 && c.locality.trim().length >= 2 && /^\d{6}$/.test(c.pincode);
  return (
    <Section title="Practice locations" actions={me.clinics.some((x) => !x.clinic.organizationId) || me.clinics.length === 0 ? <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Add location</Button> : undefined}>
      {me.clinics.length === 0 ? <EmptyState title="No practice location yet">Patients need to know where to find you.</EmptyState> : <ul className="space-y-2">{me.clinics.map(({ clinic: x }) => <li key={x.id} className="rounded-md border border-line bg-surface p-3 text-sm"><p className="font-medium">{x.name}</p><p className="text-muted">{x.addressLine}, {x.locality}, {x.city} {x.pincode}</p></li>)}</ul>}
      <Modal open={open} onClose={() => setOpen(false)} title="Add a practice location">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <TextField label="Clinic name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} required />
          <TextField label="Address" value={c.addressLine} onChange={(e) => setC({ ...c, addressLine: e.target.value })} required />
          <div className="grid grid-cols-2 gap-3"><TextField label="Area / sector" value={c.locality} onChange={(e) => setC({ ...c, locality: e.target.value })} required /><TextField label="PIN code" inputMode="numeric" maxLength={6} value={c.pincode} onChange={(e) => setC({ ...c, pincode: e.target.value })} required /></div>
          <div className="grid grid-cols-2 gap-3"><TextField label="City" value={c.city} onChange={(e) => setC({ ...c, city: e.target.value })} required /><TextField label="State" value={c.state} onChange={(e) => setC({ ...c, state: e.target.value })} required /></div>
          {add.error && <Alert tone="danger">{friendlyError(add.error, tEn)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" loading={add.isPending} disabled={!valid}>Add location</Button></div>
        </form>
      </Modal>
    </Section>
  );
}

function Credentials({ me }: { me: DoctorMe }) {
  const qc = useQueryClient();
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [type, setType] = useState<(typeof CRED_TYPES)[number][0]>("MEDICAL_REGISTRATION");
  const [regNo, setRegNo] = useState("");
  const [body, setBody] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useQuery({ queryKey: ["credentials"], queryFn: () => api<Credential[]>("/doctors/me/credentials") });
  const refresh = () => qc.invalidateQueries({ queryKey: ["credentials"] });
  const remove = useMutation({ mutationFn: (id: string) => del(`/doctors/me/credentials/${id}`), onSuccess: refresh });
  const rescan = useMutation({ mutationFn: (id: string) => post(`/doctors/me/credentials/${id}/rescan`, {}), onSuccess: refresh });
  const isReg = type === "MEDICAL_REGISTRATION";

  async function upload() {
    const f = file.current?.files?.[0];
    if (!f) return;
    setBusy(true); setErr(null);
    try {
      const ticket = await post<UploadTicket>("/doctors/me/credentials/upload-url", { filename: f.name, contentType: f.type });
      if (f.size > ticket.maxBytes) throw new Error(`That file is too large (the limit is ${Math.round(ticket.maxBytes / 1_048_576)} MB).`);
      // Straight to storage with the signed ticket: the file never passes through our servers.
      let res: Response;
      if (ticket.uploadMethod === "POST") { const fd = new FormData(); for (const [k, v] of Object.entries(ticket.uploadFields)) fd.append(k, v); fd.append("file", f); res = await fetch(ticket.uploadUrl, { method: "POST", body: fd }); }
      else res = await fetch(ticket.uploadUrl, { method: "PUT", headers: { "Content-Type": f.type }, body: f });
      if (!res.ok) throw new Error("The upload did not complete. Please try again.");
      await post("/doctors/me/credentials", { type, ...(isReg && { registrationNo: regNo.trim(), issuingBody: body.trim() }), documentKey: ticket.key });
      if (file.current) file.current.value = "";
      setRegNo(""); setBody(""); toast("Document uploaded and checked"); await refresh();
    } catch (e) { setErr(e instanceof Error && !(e instanceof ApiRequestError) ? e.message : friendlyError(e, tEn)); } finally { setBusy(false); }
  }
  return (
    <Section title="Documents">
      <p className="mb-3 text-sm text-muted">Upload a clear PDF, JPG or PNG. Files are scanned for viruses and only our review team can open them. Never upload Aadhaar or ABHA numbers.</p>
      {(list.data?.length ?? 0) > 0 && <ul className="mb-4 space-y-2">{list.data!.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface p-3 text-sm">
          <span>{CRED_TYPES.find((t) => t[0] === c.type)?.[1] ?? c.type}{c.registrationNo ? ` · ${c.registrationNo}` : ""} <Badge tone={c.scanStatus === "CLEAN" ? "success" : c.scanStatus === "INFECTED" ? "danger" : "warning"}>{c.scanStatus === "CLEAN" ? "Checked" : c.scanStatus === "INFECTED" ? "Rejected: unsafe file" : c.scanStatus === "ERROR" ? "Check pending" : "Checking"}</Badge></span>
          <span className="flex gap-1">{c.scanStatus === "ERROR" && <Button size="sm" variant="ghost" onClick={() => rescan.mutate(c.id)}>Check again</Button>}<Button size="sm" variant="ghost" onClick={() => remove.mutate(c.id)}>Remove</Button></span>
        </li>))}</ul>}
      {(remove.error || rescan.error) && <Alert tone="danger" className="mb-3">{friendlyError(remove.error ?? rescan.error, tEn)}</Alert>}
      <Card>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void upload(); }}>
          <SelectField label="Document type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>{CRED_TYPES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</SelectField>
          {isReg && <div className="grid gap-3 sm:grid-cols-2"><TextField label="Registration number" value={regNo} onChange={(e) => setRegNo(e.target.value)} required minLength={3} /><TextField label="Issued by" value={body} onChange={(e) => setBody(e.target.value)} hint="For example: Uttar Pradesh Medical Council" required minLength={2} /></div>}
          <div><label htmlFor="cred-file" className="mb-1 block text-sm font-medium">File</label><input ref={file} id="cred-file" type="file" accept="application/pdf,image/jpeg,image/png" required className="block w-full text-sm" /></div>
          {err && <Alert tone="danger">{err}</Alert>}
          <Button type="submit" loading={busy} disabled={isReg && (regNo.trim().length < 3 || body.trim().length < 2)}>Upload</Button>
        </form>
      </Card>
      {me.verificationStatus === "VERIFIED" && <p className="mt-2 text-xs text-muted">Your approved registration cannot be removed. Contact support to change it.</p>}
    </Section>
  );
}

function Page() {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useQuery({ queryKey: ["doctor-me"], queryFn: () => api<DoctorMe>("/doctors/me") });
  const specs = useQuery({ queryKey: ["specializations"], queryFn: () => api<Specialization[]>("/specializations"), staleTime: 3_600_000 });
  const noProfile = me.error instanceof ApiRequestError && me.error.status === 404;
  const submit = useMutation({ mutationFn: () => post("/doctors/me/submit", {}), onSuccess: async () => { toast("Submitted for review"); await qc.invalidateQueries({ queryKey: ["doctor-me"] }); } });
  if (me.isPending || specs.isPending) return <Skeleton className="h-64" />;
  if (me.error && !noProfile) return <Alert tone="danger">{friendlyError(me.error, tEn)}</Alert>;
  const m = me.data ?? null;
  const missing = submit.error instanceof ApiRequestError && Array.isArray((submit.error.error as unknown as { details?: { missing?: string[] } }).details?.missing) ? (submit.error.error as unknown as { details: { missing: string[] } }).details.missing : null;
  const canSubmit = m && (m.verificationStatus === "DRAFT" || m.verificationStatus === "REJECTED");
  return (
    <div className="max-w-3xl">
      <PageTitle sub={m ? `Fee shown to patients: ${rupees(m.consultationFeePaise)}` : "Tell patients who you are. Our team reviews every profile before it is shown."} actions={m && <Badge tone={STATUS_TONE[m.verificationStatus]}>{m.verificationStatus.replace("_", " ").toLowerCase()}</Badge>}>{m ? "Your profile" : "Create your profile"}</PageTitle>
      {m?.verificationStatus === "REJECTED" && <Alert tone="danger" className="mb-4">Your profile was not approved. Fix what the reviewer asked for, then submit again.</Alert>}
      <Card><ProfileForm me={m} specs={specs.data ?? []} key={m?.updatedAt ?? "new"} /></Card>
      {m && (
        <>
          <Locations me={m} />
          <Credentials me={m} />
          {canSubmit && (
            <Section title="Submit for review">
              <p className="text-sm text-muted">We need a specialization, your medical registration (which must pass the security check) and a practice location.</p>
              {submit.error && <Alert tone="warning" className="mt-3">{missing ? `Still needed: ${missing.join(", ")}.` : friendlyError(submit.error, tEn)}</Alert>}
              <Button className="mt-3" loading={submit.isPending} onClick={() => submit.mutate()}>Submit for review</Button>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
export default function DoctorProfilePage() { return <RequireAuth roles={["DOCTOR"]}><Page /></RequireAuth>; }

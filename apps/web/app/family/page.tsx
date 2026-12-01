"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, del, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Dependent } from "@/lib/types";
import { Alert, Button, Card, EmptyState, Modal, PageTitle, SelectField, Skeleton, TextField, useToast } from "@/components/ui";

const RELATIONS = ["SPOUSE", "CHILD", "PARENT", "SIBLING", "OTHER"] as const;
const relKey = (r: string) => `rel.${(RELATIONS as readonly string[]).includes(r) ? r : "OTHER"}` as `rel.${(typeof RELATIONS)[number]}`;

function Family() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<Dependent | null>(null);
  const [form, setForm] = useState({ fullName: "", relationship: "CHILD", dob: "", gender: "" });
  const list = useQuery({ queryKey: ["dependents"], queryFn: () => api<Dependent[]>("/users/me/dependents") });
  const refresh = () => qc.invalidateQueries({ queryKey: ["dependents"] });
  const add = useMutation({
    mutationFn: () => post("/users/me/dependents", { fullName: form.fullName.trim(), relationship: form.relationship, ...(form.dob && { dob: form.dob }), ...(form.gender && { gender: form.gender }) }),
    onSuccess: async () => { setOpen(false); setForm({ fullName: "", relationship: "CHILD", dob: "", gender: "" }); toast(t("family.added")); await refresh(); },
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/users/me/dependents/${id}`), onSuccess: async () => { setConfirmRemove(null); toast(t("family.removed")); await refresh(); } });

  return (
    <div className="max-w-2xl">
      <PageTitle sub={t("family.subtitle")} actions={<Button onClick={() => setOpen(true)}>{t("family.add")}</Button>}>{t("family.title")}</PageTitle>
      {list.isPending ? <Skeleton className="h-24" /> : list.error ? <Alert tone="danger">{friendlyError(list.error, t)}</Alert> : list.data.length === 0 ? (
        <EmptyState title={t("family.none")}>{t("family.noneHint")}</EmptyState>
      ) : (
        <ul className="space-y-3">{list.data.map((d) => (
          <li key={d.id}><Card className="flex items-center justify-between gap-3"><div><p className="font-medium">{d.fullName}</p><p className="text-sm text-muted">{t(relKey(d.relationship))}{d.dob ? ` · ${d.dob}` : ""}</p></div><Button variant="ghost" size="sm" onClick={() => setConfirmRemove(d)}>{t("family.remove")}</Button></Card></li>
        ))}</ul>
      )}
      <p className="mt-4 text-xs text-muted">{t("family.privacy")}</p>

      <Modal open={open} onClose={() => setOpen(false)} title={t("family.add")}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <TextField label={t("family.name")} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} minLength={2} maxLength={100} required />
          <SelectField label={t("family.relationship")} value={form.relationship} onChange={(e) => setForm({ ...form, relationship: e.target.value })}>{RELATIONS.map((r) => <option key={r} value={r}>{t(`rel.${r}` as const)}</option>)}</SelectField>
          <TextField label={t("family.dob")} type="date" max={new Date().toISOString().slice(0, 10)} value={form.dob} onChange={(e) => setForm({ ...form, dob: e.target.value })} />
          <SelectField label={t("family.gender")} value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value })}>
            <option value="">{t("family.genderSkip")}</option><option value="FEMALE">{t("gender.FEMALE")}</option><option value="MALE">{t("gender.MALE")}</option><option value="OTHER">{t("gender.OTHER")}</option>
          </SelectField>
          {add.error && <Alert tone="danger">{friendlyError(add.error, t)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setOpen(false)}>{t("common.cancel")}</Button><Button type="submit" loading={add.isPending} disabled={form.fullName.trim().length < 2}>{t("common.save")}</Button></div>
        </form>
      </Modal>
      <Modal open={!!confirmRemove} onClose={() => setConfirmRemove(null)} title={t("family.removeTitle")}>
        <p className="text-sm">{t("family.removeText", { name: confirmRemove?.fullName ?? "" })}</p>
        {remove.error && <Alert tone="danger" className="mt-3">{friendlyError(remove.error, t)}</Alert>}
        <div className="mt-4 flex justify-end gap-2"><Button variant="secondary" onClick={() => setConfirmRemove(null)}>{t("common.cancel")}</Button><Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(confirmRemove!.id)}>{t("family.remove")}</Button></div>
      </Modal>
    </div>
  );
}
export default function FamilyPage() { return <RequireAuth roles={["PATIENT"]}><Family /></RequireAuth>; }

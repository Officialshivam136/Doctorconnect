"use client";
import { Badge } from "@/components/ui";
import { useI18n } from "@/lib/i18n";
import type { ComplaintStatus } from "@/lib/types";

const TONE: Record<ComplaintStatus, "warning" | "info" | "success" | "neutral"> = { OPEN: "warning", IN_PROGRESS: "info", RESOLVED: "success", CLOSED: "neutral" };
export function ComplaintStatusBadge({ status }: { status: ComplaintStatus }) {
  const { t } = useI18n();
  return <Badge tone={TONE[status]}>{t(`support.status.${status}` as const)}</Badge>;
}

/** Roles that can ask for help: everyone who signs in except the operators who answer. */
export const HELP_ROLES = ["PATIENT", "DOCTOR", "CLINIC_ADMIN", "HOSPITAL_ADMIN", "RECEPTIONIST"] as const;

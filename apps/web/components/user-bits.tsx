"use client";
import { Badge } from "@/components/ui";
import type { AdminUserRow } from "@/lib/types";

export function UserStatusBadge({ status }: { status: AdminUserRow["status"] }) {
  return <Badge tone={status === "ACTIVE" ? "success" : status === "SUSPENDED" ? "danger" : "warning"}>{status === "PENDING_VERIFICATION" ? "pending verification" : status.toLowerCase()}</Badge>;
}

"use client";
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { ApiRequestError, api, post } from "@/lib/api";
import type { Role, User } from "@/lib/types";
import { useI18n } from "@/lib/i18n";
import { Alert, Skeleton } from "@/components/ui";

export const PATIENT_ROLES: Role[] = ["PATIENT"];
export const STAFF_ROLES: Role[] = ["CLINIC_ADMIN", "HOSPITAL_ADMIN", "RECEPTIONIST"];
export const ADMIN_ROLES: Role[] = ["PLATFORM_ADMIN"];
/** Roles that work the support queue and look accounts up. */
export const SUPPORT_ROLES: Role[] = ["PLATFORM_ADMIN", "SUPPORT_AGENT"];

/** Where each role lands after signing in. The server enforces access; this only decides where to send people. */
export function homeFor(role: Role): string {
  if (role === "DOCTOR") return "/doctor";
  if (STAFF_ROLES.includes(role) || role === "HOSPITAL_ADMIN") return "/org";
  if (ADMIN_ROLES.includes(role)) return "/admin";
  if (role === "SUPPORT_AGENT") return "/admin/support";
  return "/appointments";
}

/** Only same-site relative paths are followed after sign-in, never an address a link supplied. */
export function safeNext(next: string | null | undefined, fallback: string): string {
  return next && /^\/(?![/\\])/.test(next) ? next : fallback;
}

export function useSession() {
  const q = useQuery({ queryKey: ["me"], queryFn: () => api<User>("/users/me"), retry: false, staleTime: 60_000 });
  const unauth = q.error instanceof ApiRequestError && q.error.status === 401;
  return { user: q.data ?? null, loading: q.isPending, unauth, error: q.error && !unauth ? q.error : null, refetch: q.refetch };
}

export function useSignOut() {
  const qc = useQueryClient();
  return async () => {
    try { await post("/auth/logout", {}); } catch { /* session may already be gone */ }
    qc.clear();
    window.location.href = "/";
  };
}

/**
 * Gate for signed-in pages. Sends signed-out visitors to the sign-in page (and back afterwards), and shows a clear
 * message to signed-in users of the wrong role. The API independently refuses anything the role may not do.
 */
export function RequireAuth({ roles, children }: { roles?: Role[]; children: React.ReactNode }) {
  const { user, loading, unauth, error } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const { t } = useI18n();
  useEffect(() => {
    if (unauth) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [unauth, router, pathname]);

  if (loading || unauth) return <div aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="mt-4 h-32" /></div>;
  if (error || !user) return <Alert tone="danger">{t("common.loadError")}</Alert>;
  if (roles && !roles.includes(user.role)) {
    return (
      <Alert tone="warning">
        {t("common.wrongRole")} <a className="underline" href={homeFor(user.role)}>{t("common.goToMyArea")}</a>
      </Alert>
    );
  }
  return <>{children}</>;
}

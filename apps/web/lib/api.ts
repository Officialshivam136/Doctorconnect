export type ApiError = { code: string; message: string; details?: { path: string; message: string }[] };
export type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    public error: ApiError,
    public requestId?: string,
  ) {
    super(error.message);
  }
  get code() { return this.error.code; }
}

const csrf = () => (typeof document === "undefined" ? "" : document.cookie.split("; ").find((c) => c.startsWith("dc_csrf="))?.split("=")[1] ?? "");

async function raw(path: string, init: RequestInit) {
  return fetch(`/api/v1${path}`, {
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Client": "web", "X-CSRF-Token": csrf(), ...init.headers },
  });
}

type Body = { data: unknown; meta?: { requestId?: string; page?: PageMeta; [extra: string]: unknown } };

/** One request against the real API. Transparently refreshes the session once on 401 (except for the auth endpoints). */
async function request(path: string, init: RequestInit): Promise<Body> {
  let res: Response;
  try {
    res = await raw(path, init);
    if (res.status === 401 && !path.startsWith("/auth/")) {
      const r = await raw("/auth/refresh", { method: "POST", body: "{}" });
      if (r.ok) res = await raw(path, init);
    }
  } catch {
    throw new ApiRequestError(0, { code: "NETWORK", message: "Could not reach the server" });
  }
  const body = (await res.json().catch(() => null)) as (Body & { error?: ApiError }) | null;
  if (!res.ok) throw new ApiRequestError(res.status, body?.error ?? { code: "UNKNOWN", message: "Something went wrong" }, body?.meta?.requestId);
  return body as Body;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await request(path, init)).data as T;
}
export async function apiPage<T>(path: string, init: RequestInit = {}): Promise<{ rows: T; page: PageMeta; meta: Record<string, unknown> }> {
  const b = await request(path, init);
  return { rows: b.data as T, page: b.meta?.page ?? { page: 1, pageSize: 0, total: 0, totalPages: 1 }, meta: b.meta ?? {} };
}

const send = (method: string) => <T,>(path: string, data?: unknown, headers?: Record<string, string>) =>
  api<T>(path, { method, ...(data !== undefined && { body: JSON.stringify(data) }), ...(headers && { headers }) });
export const post = send("POST");
export const patch = send("PATCH");
export const del = <T = unknown,>(path: string) => api<T>(path, { method: "DELETE" });

/** A fresh key per user intent (not per click): retrying the same intent reuses it, so a double click cannot book twice. */
export const newIdempotencyKey = () => crypto.randomUUID();
export const withKey = (key: string) => ({ "Idempotency-Key": key });

/** Query string from an object, skipping empty values. */
export function qs(params: Record<string, string | number | boolean | undefined | null>) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

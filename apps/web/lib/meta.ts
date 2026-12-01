"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type Meta = { demo: false } | { demo: true; password: string; accounts: { role: string; email: string; label: string }[] };

/** What this deployment is. A public demo says so, and lists its shared sample accounts. Quiet: never redirects, and a failure just means "not a demo". */
export function useMeta(): Meta {
  const q = useQuery({ queryKey: ["meta"], queryFn: () => api<Meta>("/meta"), staleTime: Infinity, retry: 1, meta: { quiet: true } });
  return q.data ?? { demo: false };
}

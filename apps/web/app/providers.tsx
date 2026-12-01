"use client";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { mfaRedirect } from "@/lib/errors";
import { I18nProvider } from "@/lib/i18n";
import { ToastProvider } from "@/components/ui";
import { Shell } from "@/components/shell";

/** A privileged account whose session has not completed two-step verification is sent to set it up, instead of seeing an error on every page. */
function needMfa(e: unknown, quiet?: boolean) {
  const to = mfaRedirect(e, window.location.pathname, quiet);
  if (to) window.location.assign(to);
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () => new QueryClient({
      queryCache: new QueryCache({ onError: (e, q) => needMfa(e, q.meta?.quiet === true) }),
      mutationCache: new MutationCache({ onError: (e) => needMfa(e) }),
      defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } },
    }),
  );
  return (
    <QueryClientProvider client={client}>
      <I18nProvider>
        <ToastProvider>
          <Shell>{children}</Shell>
        </ToastProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

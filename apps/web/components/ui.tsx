"use client";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ───────────── Buttons ─────────────
type Variant = "primary" | "secondary" | "danger" | "ghost";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-primary text-white hover:bg-primary-hover",
  secondary: "border border-line bg-surface text-ink hover:bg-bg",
  danger: "bg-danger text-white hover:opacity-90",
  ghost: "text-primary hover:bg-bg",
};
export function Button({ variant = "primary", loading, className, children, disabled, size = "md", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: "sm" | "md" }) {
  return (
    <button
      {...rest}
      type={rest.type ?? "button"}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx("inline-flex items-center justify-center gap-2 rounded-md font-medium disabled:cursor-not-allowed disabled:opacity-60", size === "sm" ? "px-3 py-1.5 text-sm" : "px-4 py-2.5 text-sm", VARIANTS[variant], className)}
    >
      {loading && <Spinner className="h-4 w-4" />}
      {children}
    </button>
  );
}
export function LinkButton({ href, variant = "primary", children, className }: { href: string; variant?: Variant; children: ReactNode; className?: string }) {
  return <a href={href} className={cx("inline-flex items-center justify-center rounded-md px-4 py-2.5 text-sm font-medium", VARIANTS[variant], className)}>{children}</a>;
}

// ───────────── Fields (label, hint and error always wired to the control) ─────────────
type FieldProps = { label: string; hint?: string; error?: string | undefined; className?: string };
function useFieldIds(id?: string) {
  const auto = useId();
  const base = id ?? auto;
  return { id: base, hintId: `${base}-hint`, errId: `${base}-err` };
}
function FieldShell({ label, hint, error, ids, className, children }: FieldProps & { ids: ReturnType<typeof useFieldIds>; children: ReactNode }) {
  return (
    <div className={className}>
      <label htmlFor={ids.id} className="mb-1 block text-sm font-medium text-ink">{label}</label>
      {children}
      {hint && !error && <p id={ids.hintId} className="mt-1 text-xs text-muted">{hint}</p>}
      {error && <p id={ids.errId} role="alert" className="mt-1 text-sm text-danger">{error}</p>}
    </div>
  );
}
const control = "w-full rounded-md border border-line bg-surface px-3 py-2 text-ink placeholder:text-muted disabled:bg-bg";
const ctlProps = (ids: ReturnType<typeof useFieldIds>, hint?: string, error?: string) => ({
  id: ids.id, "aria-invalid": error ? true : undefined, "aria-describedby": error ? ids.errId : hint ? ids.hintId : undefined,
});
export function TextField({ label, hint, error, className, ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const ids = useFieldIds(rest.id);
  return <FieldShell label={label} hint={hint} error={error} ids={ids} className={className}><input {...rest} {...ctlProps(ids, hint, error)} className={control} /></FieldShell>;
}
export function TextAreaField({ label, hint, error, className, ...rest }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ids = useFieldIds(rest.id);
  return <FieldShell label={label} hint={hint} error={error} ids={ids} className={className}><textarea rows={3} {...rest} {...ctlProps(ids, hint, error)} className={control} /></FieldShell>;
}
export function SelectField({ label, hint, error, className, children, ...rest }: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const ids = useFieldIds(rest.id);
  return <FieldShell label={label} hint={hint} error={error} ids={ids} className={className}><select {...rest} {...ctlProps(ids, hint, error)} className={control}>{children}</select></FieldShell>;
}
export function CheckField({ label, hint, className, ...rest }: { label: string; hint?: string; className?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const ids = useFieldIds(rest.id);
  return (
    <div className={className}>
      <label htmlFor={ids.id} className="flex items-start gap-2 text-sm text-ink">
        <input {...rest} id={ids.id} type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--dc-primary)]" aria-describedby={hint ? ids.hintId : undefined} />
        <span>{label}</span>
      </label>
      {hint && <p id={ids.hintId} className="ml-6 mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}

// ───────────── Surfaces ─────────────
export const Card = ({ className, children }: { className?: string; children: ReactNode }) => <div className={cx("rounded-lg border border-line bg-surface p-5", className)}>{children}</div>;
export const PageTitle = ({ children, sub, actions }: { children: ReactNode; sub?: ReactNode; actions?: ReactNode }) => (
  <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
    <div><h1 className="text-2xl font-semibold tracking-tight text-secondary">{children}</h1>{sub && <p className="mt-1 text-sm text-muted">{sub}</p>}</div>
    {actions}
  </div>
);
export const Section = ({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) => (
  <section className="mt-8"><div className="mb-3 flex items-center justify-between gap-3"><h2 className="text-lg font-semibold text-secondary">{title}</h2>{actions}</div>{children}</section>
);

type Tone = "neutral" | "success" | "warning" | "danger" | "info";
const TONES: Record<Tone, string> = {
  neutral: "bg-bg text-muted border-line", success: "bg-green-50 text-green-800 border-green-200", warning: "bg-amber-50 text-amber-800 border-amber-200",
  danger: "bg-red-50 text-danger border-red-200", info: "bg-sky-50 text-sky-800 border-sky-200",
};
export const Badge = ({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) => <span className={cx("inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium", TONES[tone])}>{children}</span>;
export function Alert({ tone = "info", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <div role={tone === "danger" || tone === "warning" ? "alert" : "status"} className={cx("rounded-md border px-3 py-2 text-sm", TONES[tone], className)}>{children}</div>;
}
export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden="true" className={cx("animate-pulse rounded-md bg-line", className)} />;
export const Spinner = ({ className }: { className?: string }) => <span role="status" aria-label="Loading" className={cx("inline-block animate-spin rounded-full border-2 border-current border-t-transparent", className ?? "h-5 w-5")} />;
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line bg-surface px-6 py-10 text-center"><p className="font-medium text-secondary">{title}</p>{children && <p className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</p>}{action && <div className="mt-4">{action}</div>}</div>;
}

// ───────────── Dialog (native <dialog>: focus is trapped, Escape closes, the page behind is inert) ─────────────
export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClose} onCancel={onClose} className="m-auto w-[min(32rem,92vw)] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/40">
      {open && (
        <div className="p-5">
          <h2 id={titleId} className="text-lg font-semibold text-secondary">{title}</h2>
          <div className="mt-3">{children}</div>
        </div>
      )}
    </dialog>
  );
}

// ───────────── Tabs ─────────────
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
    onChange(next.id);
    (e.currentTarget.parentElement?.querySelector(`[data-tab="${next.id}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-1 border-b border-line">
      {tabs.map((tab, i) => (
        <button key={tab.id} role="tab" type="button" data-tab={tab.id} aria-selected={tab.id === value} tabIndex={tab.id === value ? 0 : -1} onClick={() => onChange(tab.id)} onKeyDown={(e) => onKey(e, i)}
          className={cx("-mb-px border-b-2 px-4 py-2 text-sm font-medium", tab.id === value ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink")}>{tab.label}</button>
      ))}
    </div>
  );
}

export function Pagination({ page, totalPages, onPage, labels }: { page: number; totalPages: number; onPage: (p: number) => void; labels: { prev: string; next: string; of: string } }) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label="Pagination" className="mt-4 flex items-center justify-between">
      <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>{labels.prev}</Button>
      <span className="text-sm text-muted">{page} {labels.of} {totalPages}</span>
      <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>{labels.next}</Button>
    </nav>
  );
}

// ───────────── Toasts ─────────────
type Toast = { id: number; tone: Tone; text: string };
const ToastCtx = createContext<(text: string, tone?: Tone) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Tone = "success") => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, tone, text }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(22rem,92vw)] flex-col gap-2">
        {items.map((t) => <div key={t.id} className={cx("pointer-events-auto rounded-md border px-3 py-2 text-sm shadow", TONES[t.tone])}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}

/** Wraps a table so it scrolls sideways on a phone instead of breaking the page. */
export const TableWrap = ({ children }: { children: ReactNode }) => <div className="overflow-x-auto rounded-lg border border-line bg-surface"><table className="w-full min-w-[32rem] text-left text-sm">{children}</table></div>;
export const Th = ({ children }: { children?: ReactNode }) => <th scope="col" className="border-b border-line bg-bg px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted">{children}</th>;
export const Td = ({ children, className }: { children?: ReactNode; className?: string }) => <td className={cx("border-b border-line px-3 py-2 align-top", className)}>{children}</td>;

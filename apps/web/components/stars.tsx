"use client";
import { useId } from "react";
import { useI18n } from "@/lib/i18n";

const Star = ({ filled }: { filled: boolean }) => (
  <svg viewBox="0 0 20 20" className="h-6 w-6" aria-hidden="true" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4">
    <path d="M10 1.8l2.4 5.2 5.6.6-4.2 3.8 1.2 5.5L10 14.1 5 16.9l1.2-5.5L2 7.6l5.6-.6L10 1.8z" strokeLinejoin="round" />
  </svg>
);

/** Read-only rating: the number is announced to screen readers, the stars are decoration. */
export function Stars({ value, className }: { value: number; className?: string }) {
  const { t } = useI18n();
  return (
    <span className={`inline-flex items-center text-amber-500 ${className ?? ""}`} role="img" aria-label={t("review.stars", { n: value })}>
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} filled={i <= Math.round(value)} />)}
    </span>
  );
}

/** A rating chosen with radio buttons, so it works by keyboard (arrow keys) and with a screen reader. */
export function StarInput({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  const { t } = useI18n();
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1 block text-sm font-medium text-ink">{label}</legend>
      <div className="flex gap-1 text-amber-500">
        {[1, 2, 3, 4, 5].map((i) => (
          <label key={i} className="cursor-pointer rounded-md p-0.5 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary">
            <input type="radio" name={name} value={i} checked={value === i} onChange={() => onChange(i)} className="sr-only" aria-label={t("review.stars", { n: i })} />
            <Star filled={i <= value} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

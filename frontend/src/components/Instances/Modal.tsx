import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { parseTs } from "../../api/time";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("keydown", esc);
      prev?.focus?.();
    };
  }, []);
  return (
    // The scrim's black/60 is intentionally theme-independent: it only dims whatever is behind the dialog.
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/60 p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key !== "Tab" || !ref.current) return;
          const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
          if (!items.length) { e.preventDefault(); return; }
          const first = items[0], last = items[items.length - 1], active = document.activeElement;
          if (e.shiftKey && (active === first || active === ref.current)) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
        }}
        className={`flex max-h-full w-full flex-col rounded-md border border-line bg-panel text-sm shadow-2xl outline-none ${wide ? "max-w-4xl" : "max-w-xl"}`}
      >
        <div className="flex h-10 shrink-0 items-center border-b border-line px-4">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button aria-label={`Close ${title}`} onClick={onClose} className="ml-auto rounded p-1 text-muted hover:bg-line hover:text-ink">
            <X size={15} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
      </div>
    </div>
  );
}

export const btn =
  "inline-flex items-center gap-1.5 rounded border border-line bg-surface px-2.5 py-1 text-xs hover:bg-line disabled:cursor-not-allowed disabled:opacity-50";
export const btnPrimary =
  "inline-flex items-center gap-1.5 rounded border border-accent/60 bg-accent/20 px-2.5 py-1 text-xs text-ink hover:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-50";
export const input =
  "w-full rounded border border-control bg-surface px-2 py-1 text-sm focus:border-accent focus:outline-none disabled:opacity-50";

export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="text-xs text-muted">
      <label className="block">
        <span className="mb-1 block">{label}</span>
        {children}
      </label>
      {hint && <div className="mt-1 text-[11px] text-muted">{hint}</div>}
      {error && <div role="alert" className="mt-1 text-[11px] text-red-400">{error}</div>}
    </div>
  );
}

export function fmtTime(s: string | null | undefined): string {
  if (!s) return "-";
  const d = parseTs(s);
  return d ? d.toLocaleString() : s;
}

export function fmtDuration(s: number | null | undefined): string {
  if (s == null) return "-";
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

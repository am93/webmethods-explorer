import { useRef, type KeyboardEvent } from "react";
import { viewStore, useAppView, type AppView } from "./viewStore";

const VIEWS: { id: AppView; label: string }[] = [
  { id: "explorer", label: "Explorer" },
  { id: "release", label: "Release check" },
  { id: "changes", label: "Changes" },
];

export const viewTabId = (v: AppView) => `view-tab-${v}`;
export const viewPanelId = (v: AppView) => `view-panel-${v}`;

/** Header tablist "Explorer | Release check | Changes" (arrow keys / Home / End move and activate; roving tabindex). */
export default function ViewToggle() {
  const view = useAppView();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (e: KeyboardEvent) => {
    const i = VIEWS.findIndex((v) => v.id === view);
    const next = e.key === "ArrowRight" ? (i + 1) % VIEWS.length
      : e.key === "ArrowLeft" ? (i - 1 + VIEWS.length) % VIEWS.length
        : e.key === "Home" ? 0 : e.key === "End" ? VIEWS.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    viewStore.set(VIEWS[next].id);
    refs.current[next]?.focus();
  };

  return (
    <div role="tablist" aria-label="View" onKeyDown={onKeyDown} className="ml-3 flex items-center gap-0.5 rounded border border-line p-0.5 text-xs">
      {VIEWS.map((v, i) => {
        const on = v.id === view;
        return (
          <button
            key={v.id}
            ref={(el) => { refs.current[i] = el; }}
            id={viewTabId(v.id)}
            role="tab"
            aria-selected={on}
            aria-controls={viewPanelId(v.id)}
            tabIndex={on ? 0 : -1}
            onClick={() => viewStore.set(v.id)}
            className={`rounded px-2 py-0.5 ${on ? "bg-accent/25 text-ink" : "text-muted hover:bg-line hover:text-ink"}`}
          >
            {v.label}
          </button>
        );
      })}
    </div>
  );
}

import { useState, type KeyboardEvent } from "react";
import { Lightbulb, X } from "lucide-react";
import { TIPS, pickTip, type Tip } from "./tips";
import { tipsStore, useTipsEnabled } from "./tipsStore";

export interface TipOfTheDayProps {
  tips?: readonly Tip[];
  /** Random source for the first tip (tests inject one). */
  rng?: () => number;
}

/**
 * One random usage tip in the bottom-right corner, once per app load. Closing hides it until the next load;
 * "Don't show tips again" also turns the setting off (Settings > Appearance turns it back on for the next load).
 * It never takes focus and has no animation. From the sm breakpoint it sits 5rem above the bottom edge, clear of the
 * Release check legend strip (up to ~71px high), and is narrow enough to stay over the Details panel, clear of the
 * explorer graph's minimap, from 1024px wide; on phones it spans the width. z-[35]: above graph overlays and the tree menu (z-30), below dialogs
 * (z-40) and the graph context menu (z-50).
 */
export default function TipOfTheDay({ tips = TIPS, rng }: TipOfTheDayProps) {
  const enabled = useTipsEnabled();
  // The setting as it was at load: switching it on later only takes effect at the next start.
  const [atLoad] = useState(enabled);
  const [index, setIndex] = useState(() => tips.indexOf(pickTip(tips, rng)));
  const [closed, setClosed] = useState(false);
  // Turned off in Settings while shown: closed for this session (turning it on again waits for the next start).
  if (!enabled && !closed) setClosed(true);
  if (!atLoad || !enabled || closed || !tips.length) return null;
  const tip = tips[index];
  const close = () => setClosed(true);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    close();
  };
  return (
    <aside
      aria-label="Tip of the day"
      onKeyDown={onKeyDown}
      data-testid="tip-of-the-day"
      className="fixed bottom-3 left-3 right-3 z-[35] rounded-md border border-line bg-panel p-3 text-xs text-ink shadow-xl sm:bottom-20 sm:left-auto sm:w-60 xl:w-72"
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <Lightbulb size={14} aria-hidden className="shrink-0 text-accent" />
        <p className="text-[11px] font-medium uppercase tracking-wider text-muted">Tip of the day</p>
        <button aria-label="Close tip" title="Close tip" onClick={close} className="-mr-1 ml-auto rounded p-0.5 text-muted hover:bg-line hover:text-ink">
          <X size={14} aria-hidden />
        </button>
      </div>
      {tip.keys && tip.keys.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1" aria-hidden>
          {tip.keys.map((k) => <kbd key={k} className="rounded border border-line bg-surface px-1 font-mono text-[10px] text-ink">{k}</kbd>)}
        </div>
      )}
      <p data-tip-id={tip.id} className="leading-snug">{tip.text}</p>
      <div className="mt-2 flex items-center gap-3 text-[11px]">
        {tips.length > 1 && (
          <button onClick={() => setIndex((i) => (i + 1) % tips.length)} className="text-accent hover:underline">Next tip</button>
        )}
        <button onClick={() => { tipsStore.setEnabled(false); close(); }} className="ml-auto text-muted hover:text-ink hover:underline">
          Don&apos;t show tips again
        </button>
      </div>
    </aside>
  );
}

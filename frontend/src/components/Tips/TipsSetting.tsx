import { tipsStore, useTipsEnabled } from "./tipsStore";

/** Settings > Appearance: turns the tip of the day on or off (stored in this browser). */
export default function TipsSetting() {
  const on = useTipsEnabled();
  return (
    <div className="mt-3">
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={on} onChange={(e) => tipsStore.setEnabled(e.target.checked)} aria-describedby="tips-setting-hint" />
        Show tip of the day
      </label>
      <p id="tips-setting-hint" className="ml-5 mt-0.5 text-[11px] text-muted">
        One usage tip in the bottom right corner when the application starts. Turning it on takes effect at the next start.
      </p>
    </div>
  );
}

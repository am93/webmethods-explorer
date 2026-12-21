import type { EntityState, PackageState } from "../../../api/gitTypes";
import { useTheme } from "../../../theme/themeStore";
import { PACKAGE_STATE_CLASS, StateBadge } from "./ChangeNodes";
import { PACKAGE_STATE_LABEL } from "./model";

const PKG_STATES: PackageState[] = ["modified", "added", "deleted"];
const ENT_STATES: EntityState[] = ["modified", "added", "renamed", "deleted"];

/** Legend below the change graph: package borders, entity badges, ghosts and the dependency arrow. */
export default function ChangesLegend() {
  const { tokens } = useTheme();
  return (
    <div role="group" aria-label="Changes graph legend" className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-panel px-3 py-1.5 text-[11px] text-muted">
      <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {PKG_STATES.map((s) => (
          <li key={s} data-legend-package={s} className="flex items-center gap-1.5">
            <span aria-hidden className={`inline-block h-3 w-5 rounded-sm border-2 bg-panel ${PACKAGE_STATE_CLASS[s]}`} />
            <span>{PACKAGE_STATE_LABEL[s]} package</span>
          </li>
        ))}
        {ENT_STATES.map((s) => (
          <li key={s} data-legend-entity={s} className="flex items-center gap-1">
            <StateBadge state={s} />
            <span className="sr-only">{s} entity</span>
          </li>
        ))}
        <li data-legend-ghost className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-5 rounded-sm border border-dashed border-muted" style={{ opacity: 0.6 }} />
          <span>Ghost: deleted or not in the last scan</span>
        </li>
        <li data-legend-edge className="flex items-center gap-1.5">
          <svg width="34" height="8" aria-hidden>
            <line x1="0" y1="4" x2="28" y2="4" stroke={tokens.accent} strokeWidth="2" />
            <path d="M27 0 L34 4 L27 8 Z" fill={tokens.accent} />
          </svg>
          <span>Uses (between changed items only)</span>
        </li>
      </ul>
      <span className="ml-auto">Numbers on arrows: dependencies. Double-click a package to show its entities.</span>
    </div>
  );
}

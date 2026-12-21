import type { EntityState, PackageState } from "../../../api/gitTypes";
import { useTheme } from "../../../theme/themeStore";
import { PACKAGE_STATE_CLASS, StateBadge } from "./ChangeNodes";
import { ENTITY_STATE_LABEL, PACKAGE_STATE_LABEL, type GraphMode } from "./model";

const PKG_STATES: PackageState[] = ["modified", "added", "deleted"];
const ENT_STATES: EntityState[] = ["modified", "added", "renamed", "deleted"];

/**
 * Legend below the change graph: every colour and border it uses (package borders, the count badge, entity state
 * badges, ghosts, the selection ring, the arrow) and what the numbers and gestures mean in the current mode.
 */
export default function ChangesLegend({ mode }: { mode: GraphMode }) {
  const { tokens } = useTheme();
  return (
    <div role="group" aria-label="Changes graph legend" className="flex flex-col gap-1 border-t border-line bg-panel px-3 py-1.5 text-[11px] text-muted">
      <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {PKG_STATES.map((s) => (
          <li key={s} data-legend-package={s} className="flex items-center gap-1.5">
            <span aria-hidden className={`inline-block h-3 w-5 rounded-sm border-2 bg-panel ${PACKAGE_STATE_CLASS[s]}`} />
            <span>{PACKAGE_STATE_LABEL[s]} package</span>
          </li>
        ))}
        <li data-legend-count className="flex items-center gap-1.5">
          <span aria-hidden className="rounded-full bg-accent/25 px-1.5 text-[10px] font-semibold text-ink">3</span>
          <span>Changes in the package</span>
        </li>
        <li data-legend-entities className="flex items-center gap-1">
          <span>Entity:</span>
          {ENT_STATES.map((s) => (
            <span key={s} data-legend-entity={s} className="flex items-center">
              <StateBadge state={s} />
              <span className="sr-only">{ENTITY_STATE_LABEL[s]}</span>
            </span>
          ))}
        </li>
        <li data-legend-ghost className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-5 rounded-sm border border-dashed border-muted" />
          <span className="italic">Ghost: deleted or not in the last scan</span>
        </li>
        <li data-legend-selected className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-5 rounded-sm border border-line ring-2 ring-accent ring-offset-1 ring-offset-panel" />
          <span>Selected</span>
        </li>
        <li data-legend-edge className="flex items-center gap-1.5">
          <svg width="34" height="8" aria-hidden>
            <line x1="0" y1="4" x2="28" y2="4" stroke={tokens.accent} strokeWidth="2" />
            <path d="M27 0 L34 4 L27 8 Z" fill={tokens.accent} />
          </svg>
          <span>Uses (only between changed items)</span>
        </li>
      </ul>
      <p data-legend-hint>
        {mode === "package"
          ? "Numbers on arrows: dependent entity pairs (to or from a closed package) or dependencies (between two entities). "
            + "Double-click a package or use its arrow to show its changed entities; double-click an entity to open it in the explorer."
          : "Numbers on arrows: dependencies between the two entities. Double-click an entity to open it in the explorer."}
      </p>
    </div>
  );
}

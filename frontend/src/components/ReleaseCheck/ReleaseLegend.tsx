import { useTheme } from "../../theme/themeStore";
import type { ReleaseGNode } from "../../api/releaseTypes";
import { edgeLook, type EdgeFamily } from "./graphLayout";
import { STATE_CLASS, STATE_LABEL } from "./ReleaseGraphNode";

const STATES: ReleaseGNode["state"][] = ["match", "dimmed", "new"];
const EDGE_LABEL: Record<EdgeFamily, string> = {
  depends_on: "New ticket uses pool package",
  used_by: "Pool package uses new ticket",
};

/** Legend below the release graph: the three package states and the two edge families. */
export default function ReleaseLegend() {
  const { tokens } = useTheme();
  return (
    <div aria-label="Release graph legend" role="group" className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-panel px-3 py-1.5 text-[11px] text-muted">
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {STATES.map((s) => (
          <li key={s} data-legend-state={s} className="flex items-center gap-1.5">
            <span aria-hidden className={`inline-block h-3 w-5 rounded-sm ${STATE_CLASS[s]}`} style={s === "dimmed" ? { opacity: +tokens.dimOpacity } : undefined} />
            <span>{STATE_LABEL[s]}</span>
          </li>
        ))}
        {(["depends_on", "used_by"] as EdgeFamily[]).map((f) => {
          const look = edgeLook(f, tokens);
          return (
            <li key={f} data-legend-edge={f} className="flex items-center gap-1.5">
              <svg width="34" height="8" aria-hidden>
                <line x1="0" y1="4" x2="28" y2="4" stroke={look.color} strokeWidth="2" strokeDasharray={look.dash} />
                <path d="M27 0 L34 4 L27 8 Z" fill={look.color} />
              </svg>
              <span>{EDGE_LABEL[f]}</span>
            </li>
          );
        })}
      </ul>
      <span className="ml-auto">Numbers on arrows: findings. Click a highlighted package to filter the list.</span>
    </div>
  );
}

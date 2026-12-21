import { useEffect, useRef } from "react";
import { ExternalLink, FileText, Package } from "lucide-react";
import type { ChangesOut } from "../../../api/gitTypes";
import { AssetTypeIcon } from "../../PackageTree/assetIcon";
import { StateBadge } from "./ChangeNodes";
import { entityLabel, ghostReason, packageLabel, PACKAGE_STATE_LABEL } from "./model";

export interface ChangesListProps {
  changes: ChangesOut;
  selectedId: string | null;
  /** Select an item and bring its node into view (opens its package when needed). */
  onFocus: (id: string) => void;
  /** Open an entity (asset id of the last scan) in the explorer. */
  onOpen: (assetId: string) => void;
}

const ROW = "flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-left";
const rowState = (selected: boolean) => (selected ? "bg-accent/25 text-ink" : "text-ink hover:bg-line");

/**
 * Every changed package with its changed entities (deleted and unscanned ghosts included), package-level files,
 * entities renamed away and the files outside any package. A click focuses the item in the graph.
 */
export default function ChangesList({ changes, selectedId, onFocus, onOpen }: ChangesListProps) {
  const entById = new Map(changes.entities.map((e) => [e.id, e]));
  const box = useRef<HTMLDivElement>(null);
  // The item selected in the graph scrolls into view here.
  useEffect(() => {
    if (!selectedId) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-item="${selectedId.replace(/["\\]/g, "\\$&")}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);
  const ghosts = changes.ghosts.length;
  return (
    <div ref={box} className="flex h-full min-h-0 flex-col overflow-auto text-xs">
      <ul aria-label="Changed packages" className="flex flex-col gap-1 p-1.5">
        {changes.packages.map((p) => (
          <li key={p.id} className="flex flex-col">
            <button data-item={p.id} aria-pressed={p.id === selectedId} aria-label={packageLabel(p)} onClick={() => onFocus(p.id)}
              className={`group ${ROW} font-medium ${rowState(p.id === selectedId)}`}>
              <Package size={13} aria-hidden className="shrink-0 text-accent" />
              <span className="truncate" title={p.name}>{p.name}</span>
              <span aria-hidden className={`ml-auto shrink-0 text-[10px] font-normal ${p.id === selectedId ? "" : "text-muted group-hover:text-ink"}`}>
                {PACKAGE_STATE_LABEL[p.state].toLowerCase()} · {p.change_count}
              </span>
            </button>
            {(p.entities.length > 0 || p.package_level_files > 0 || p.renamed_away.length > 0 || p.entity_count > p.entities.length) && (
              <ul aria-label={`Changes in ${p.name}`} className="ml-3 flex flex-col border-l border-line pl-1">
                {p.entities.map((id) => {
                  const e = entById.get(id);
                  if (!e) return null;
                  const ghost = ghostReason(e);
                  return (
                    <li key={id} className="flex min-w-0 items-center">
                      <button data-item={id} aria-pressed={id === selectedId} aria-label={entityLabel(e)} onClick={() => onFocus(id)}
                        title={`${e.qualified_name}${ghost ? ` (${ghost})` : ""}`}
                        className={`${ROW} ${rowState(id === selectedId)}`}>
                        <AssetTypeIcon type={e.type} size={12} />
                        <span className={`truncate ${e.ghost ? "italic" : ""} ${e.state === "deleted" ? "line-through" : ""}`}>{e.name}</span>
                        <span className="ml-auto" />
                        <StateBadge state={e.state} />
                      </button>
                      {e.asset_id && (
                        <button onClick={() => onOpen(e.asset_id!)} aria-label={`Open ${e.qualified_name} in explorer`}
                          title={`Open ${e.qualified_name} in the explorer`}
                          className="shrink-0 rounded p-0.5 text-muted hover:bg-line hover:text-ink">
                          <ExternalLink size={12} aria-hidden />
                        </button>
                      )}
                    </li>
                  );
                })}
                {p.entity_count > p.entities.length && (
                  <li className="px-1.5 py-0.5 text-[11px] text-amber-300">
                    {p.entity_count - p.entities.length} more changed entities not shown (result truncated)
                  </li>
                )}
                {p.package_level_files > 0 && (
                  <li className="flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] text-muted" title={p.paths.join("\n")}>
                    <FileText size={12} aria-hidden className="shrink-0" />
                    {p.package_level_files} package-level {p.package_level_files === 1 ? "file" : "files"}
                  </li>
                )}
                {p.renamed_away.map((qn) => (
                  <li key={qn} className="truncate px-1.5 py-0.5 text-[11px] text-muted" title={`${qn}: renamed into another package`}>
                    <span className="line-through">{qn}</span> (renamed away)
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {(ghosts > 0 || changes.outside.count > 0 || changes.ignored_count > 0) && (
        <div className="mt-auto flex flex-col gap-1 border-t border-line p-2 text-[11px] text-muted">
          {ghosts > 0 && <p>{ghosts} {ghosts === 1 ? "ghost entity" : "ghost entities"} (deleted or not in the last scan) shown dashed.</p>}
          <OutsideNote changes={changes} />
        </div>
      )}
    </div>
  );
}

/** Files outside any package and ignored *.bak files (shown in the list and in the empty state). */
export function OutsideNote({ changes }: { changes: ChangesOut }) {
  const { outside, ignored_count: ignored } = changes;
  return (
    <>
      {outside.count > 0 && (
        <details>
          <summary className="cursor-pointer">{outside.count} changed {outside.count === 1 ? "file is" : "files are"} outside any package</summary>
          <ul className="mt-1 flex flex-col gap-0.5 pl-3 font-mono">
            {outside.sample.map((p) => <li key={p} className="truncate" title={p}>{p}</li>)}
            {outside.count > outside.sample.length && <li>… and {outside.count - outside.sample.length} more</li>}
          </ul>
        </details>
      )}
      {ignored > 0 && <p>{ignored} backup {ignored === 1 ? "file" : "files"} (*.bak) ignored.</p>}
    </>
  );
}

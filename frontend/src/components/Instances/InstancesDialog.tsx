import { useState } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { InstanceOut } from "../../api/managementTypes";
import { useDeleteInstance } from "../../hooks/useInstances";
import { useInstances as useInstanceList } from "../../hooks/useInventory";
import { selectionStore } from "../../stores/selectionStore";
import { dialogStore } from "./dialogStore";
import InstanceForm from "./InstanceForm";
import { Modal, btn, btnPrimary } from "./Modal";

type View = { mode: "list" } | { mode: "form"; instance?: InstanceOut };

export default function InstancesDialog({ startWithAdd, onClose }: { startWithAdd?: boolean; onClose: () => void }) {
  const list = useInstanceList();
  const del = useDeleteInstance();
  const [view, setView] = useState<View>(startWithAdd ? { mode: "form" } : { mode: "list" });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const items = list.data ?? [];

  return (
    <Modal title="Instances" onClose={onClose}>
      {view.mode === "form" ? (
        <InstanceForm
          instance={view.instance}
          onCancel={() => setView({ mode: "list" })}
          onDone={(saved) => {
            if (!selectionStore.getState().instanceId) selectionStore.setInstance(saved.id);
            setView({ mode: "list" });
          }}
        />
      ) : (
        <div>
          <div className="mb-3 flex items-center">
            <span className="text-xs text-muted">{items.length} configured</span>
            <button className={`${btnPrimary} ml-auto`} onClick={() => setView({ mode: "form" })}><Plus size={13} /> Add instance</button>
          </div>
          {list.isLoading && <div className="text-xs text-muted">Loading…</div>}
          {list.error && <div role="alert" className="text-xs text-red-400">Failed to load instances: {(list.error as Error).message}</div>}
          {!list.isLoading && !items.length && <div className="rounded border border-dashed border-line p-4 text-center text-xs text-muted">No instances yet.</div>}
          <ul className="divide-y divide-line rounded border border-line">
            {items.map((i) => {
              const fixture = i.scan_config?.source === "fixture";
              return (
                <li key={i.id} className="p-2.5">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{i.name}</div>
                      <div className="truncate font-mono text-[11px] text-muted">
                        {i.scan_config?.source === "folder" ? `local folder: ${String(i.scan_config?.folder_path ?? "")}` : fixture ? `demo fixture: ${String(i.scan_config?.fixture_dir ?? "")}` : `${i.protocol}://${i.host}:${i.port} as ${i.username}`}
                        {!fixture && !i.verify_tls && <span className="ml-2 text-amber-400">TLS verify off</span>}
                      </div>
                    </div>
                    <button aria-label={`Scan ${i.name}`} className={btn} onClick={() => dialogStore.open("scans", { instanceId: i.id })}><RefreshCw size={12} /> Scan</button>
                    <button aria-label={`Edit ${i.name}`} className={btn} onClick={() => setView({ mode: "form", instance: i })}><Pencil size={12} /> Edit</button>
                    <button aria-label={`Delete ${i.name}`} className={btn} onClick={() => setConfirmId(i.id)}><Trash2 size={12} /></button>
                  </div>
                  {confirmId === i.id && (
                    <div role="alertdialog" aria-label={`Confirm delete ${i.name}`} className="mt-2 rounded border border-red-500/40 bg-red-500/10 p-2 text-xs">
                      <p className="mb-2 text-red-300">Delete "{i.name}"? Its inventory, dependencies and scan history are removed from this app. The Integration Server itself is not touched.</p>
                      {del.error && <p role="alert" className="mb-2 text-red-400">{(del.error as Error).message}</p>}
                      <div className="flex gap-2">
                        <button className={btn} onClick={() => setConfirmId(null)}>Keep</button>
                        <button className="rounded border border-red-500/60 bg-red-500/20 px-2.5 py-1 text-xs hover:bg-red-500/30" disabled={del.isPending} onClick={() => del.mutate(i.id, { onSuccess: () => setConfirmId(null) })}>
                          Confirm delete
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Modal>
  );
}

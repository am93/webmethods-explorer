import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Power } from "lucide-react";
import { request } from "../../api/http";
import { Modal, btn, btnPrimary } from "../Instances/Modal";
import { shutdownStore } from "./shutdownStore";

/** Header button that stops the whole application; shown only when the server says it can be done from here. */
export default function ShutdownControl() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["application"], queryFn: () => request<{ can_shutdown: boolean }>("GET", "/api/application") });
  const [open, setOpen] = useState(false);
  const stop = useMutation({
    mutationFn: () => request("POST", "/api/application/shutdown"),
    onSuccess: () => {
      // The server is going away: unmount the app and forget every query so nothing polls or retries.
      shutdownStore.markStopped();
      void qc.cancelQueries();
      qc.clear();
    },
  });
  if (info.data?.can_shutdown !== true) return null;
  const close = () => {
    if (stop.isPending) return;
    stop.reset();
    setOpen(false);
  };
  return (
    <>
      <button aria-label="Shut down" title="Shut down" onClick={() => setOpen(true)} className="rounded p-1.5 text-muted hover:bg-line hover:text-ink">
        <Power size={16} />
      </button>
      {open && (
        <Modal title="Shut down the app" onClose={close}>
          <p className="mb-3 text-xs">
            This stops webMethods Explorer and closes its console window. A running scan will be cancelled. Start the app
            again to keep using it.
          </p>
          {stop.error && <p role="alert" className="mb-3 text-xs text-red-400">Could not shut down: {(stop.error as Error).message}</p>}
          <div className="flex justify-end gap-2">
            <button className={btn} onClick={close} disabled={stop.isPending}>Cancel</button>
            <button className={btnPrimary} onClick={() => stop.mutate()} disabled={stop.isPending}>
              {stop.isPending && <Loader2 size={12} className="animate-spin" />} Shut down
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

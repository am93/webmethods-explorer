import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { request } from "../../api/http";
import { Modal, btn, btnPrimary } from "../Instances/Modal";
import { shutdownStore } from "./shutdownStore";

export default function ShutdownDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const stop = useMutation({
    mutationFn: () => request("POST", "/api/application/shutdown"),
    onSuccess: () => {
      // The server is going away: unmount the app and forget every query so nothing polls or retries.
      shutdownStore.markStopped();
      onClose();
      void qc.cancelQueries();
      qc.clear();
    },
  });
  const close = () => {
    if (!stop.isPending) onClose();
  };
  return (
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
  );
}

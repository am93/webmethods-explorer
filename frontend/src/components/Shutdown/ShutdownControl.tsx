import { Power } from "lucide-react";
import { dialogStore } from "../Instances/dialogStore";
import { useCanShutdown } from "./useCanShutdown";

/** Header button that stops the whole application; shown only when that can be done from here. */
export default function ShutdownControl() {
  if (!useCanShutdown()) return null;
  return (
    <button aria-label="Shut down" title="Shut down" onClick={() => dialogStore.open("shutdown")} className="rounded p-1.5 text-muted hover:bg-line hover:text-ink">
      <Power size={16} />
    </button>
  );
}

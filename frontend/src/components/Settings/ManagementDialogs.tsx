import { dialogStore, useDialog } from "../Instances/dialogStore";
import InstancesDialog from "../Instances/InstancesDialog";
import ScansPanel from "../Scans/ScansPanel";
import SettingsDialog from "./SettingsDialog";
import ShutdownDialog from "../Shutdown/ShutdownDialog";

/** Renders whichever management dialog is open; mounted once in the app layout. */
export default function ManagementDialogs() {
  const d = useDialog();
  const close = () => dialogStore.close();
  if (d.kind === "instances") return <InstancesDialog startWithAdd={d.add} onClose={close} />;
  if (d.kind === "scans") return <ScansPanel initialInstanceId={d.instanceId} onClose={close} />;
  if (d.kind === "settings") return <SettingsDialog onClose={close} />;
  if (d.kind === "shutdown") return <ShutdownDialog onClose={close} />;
  return null;
}

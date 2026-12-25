import { useState } from "react";
import { DatabaseBackup, Download, Loader2, Power, RotateCcw } from "lucide-react";
import { EXPORT_KINDS, exportUrl } from "../../api/settingsApi";
import type { AppSettings } from "../../api/managementTypes";
import { useInstances } from "../../hooks/useInventory";
import { useBackupNow, useBackups, useCancelRestore, useRestoreBackup, useSaveSettings, useSettings, useStagedRestore } from "../../hooks/useSettings";
import { useSelection } from "../../stores/selectionStore";
import ThemePicker from "./ThemePicker";
import { dialogStore } from "../Instances/dialogStore";
import { useCanShutdown } from "../Shutdown/useCanShutdown";
import TipsSetting from "../Tips/TipsSetting";
import { Modal, btn, btnPrimary, fmtTime, input } from "../Instances/Modal";

type Sched = AppSettings["scheduled_scan"];

function ScheduleForm({ initial }: { initial: Sched }) {
  const [s, setS] = useState<Sched>(initial);
  const [err, setErr] = useState<string | null>(null);
  const save = useSaveSettings();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!Number.isInteger(s.interval_minutes) || s.interval_minutes < 5 || s.interval_minutes > 525600) {
      setErr("Interval must be a whole number of minutes (5 to 525600)");
      return;
    }
    setErr(null);
    save.mutate(s);
  };
  return (
    <form onSubmit={submit} noValidate aria-label="Scheduled scans" className="space-y-2">
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Run scans on a schedule
      </label>
      <div className="flex gap-3">
        <label className="text-xs text-muted">
          <span className="mb-1 block">Interval (minutes)</span>
          <input className={`${input} w-32`} type="number" min={5} max={525600} value={Number.isFinite(s.interval_minutes) ? s.interval_minutes : ""} onChange={(e) => setS({ ...s, interval_minutes: e.target.valueAsNumber })} />
        </label>
        <label className="text-xs text-muted">
          <span className="mb-1 block">Scan type</span>
          <select className={input} value={s.kind} onChange={(e) => setS({ ...s, kind: e.target.value as Sched["kind"] })}>
            <option value="incremental">Incremental</option>
            <option value="full">Full</option>
          </select>
        </label>
      </div>
      {err && <div role="alert" className="text-xs text-red-400">{err}</div>}
      {save.error && <div role="alert" className="text-xs text-red-400">Could not save: {(save.error as Error).message}</div>}
      <div className="flex items-center gap-2">
        <button type="submit" className={btnPrimary} disabled={save.isPending}>Save settings</button>
        {save.isSuccess && <span role="status" className="text-[11px] text-emerald-400">Saved</span>}
      </div>
    </form>
  );
}

function Backups() {
  const list = useBackups();
  const now = useBackupNow();
  const restore = useRestoreBackup();
  const staged = useStagedRestore();
  const cancel = useCancelRestore();
  const [confirm, setConfirm] = useState<string | null>(null);
  const canShutdown = useCanShutdown();
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <button className={btn} onClick={() => now.mutate()} disabled={now.isPending}>
          {now.isPending ? <Loader2 size={12} className="animate-spin" /> : <DatabaseBackup size={12} />} Back up now
        </button>
        {now.data && <span role="status" className="text-[11px] text-emerald-400">Created {now.data.file}</span>}
      </div>
      {now.error && <div role="alert" className="text-xs text-red-400">Backup failed: {(now.error as Error).message}</div>}
      {list.error && <div role="alert" className="text-xs text-red-400">Failed to load backups: {(list.error as Error).message}</div>}
      {staged.data?.staged && (
        <div className="mb-2 flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300">
          <span className="flex-1">A restore is staged: it replaces the current data the next time the application starts.</span>
          <button
            className={btn}
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(undefined, { onSuccess: () => { restore.reset(); setConfirm(null); } })}
          >Cancel staged restore</button>
        </div>
      )}
      {(staged.error || cancel.error) && <div role="alert" className="text-xs text-red-400">Staged restore: {((cancel.error ?? staged.error) as Error).message}</div>}
      {list.data && !list.data.length && <div className="text-xs text-muted">No backups yet.</div>}
      <ul className="divide-y divide-line rounded border border-line">
        {list.data?.map((b) => (
          <li key={b.file} className="p-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono">{b.file}</span>
              <span className="text-[11px] text-muted">{(b.size / 1024).toFixed(0)} KiB - {fmtTime(b.created_at)}</span>
              <button className={btn} onClick={() => { restore.reset(); setConfirm(b.file); }}><RotateCcw size={12} /> Restore</button>
            </div>
            {confirm === b.file && (
              <div role="alertdialog" aria-label={`Confirm restore ${b.file}`} className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-2">
                {restore.isSuccess ? (
                  <>
                    <p role="status" className="text-emerald-400">
                      Restore staged. It is applied the next time the application starts:{" "}
                      {canShutdown ? "use Shut down (the power button in the top bar)" : "stop the app"}, then start {canShutdown ? "the app" : "it"} again.
                    </p>
                    {canShutdown && <button className={`${btn} mt-2`} onClick={() => dialogStore.open("shutdown")}><Power size={12} /> Shut down…</button>}
                  </>
                ) : (
                  <>
                    <p className="mb-2 text-amber-300">Restore {b.file}? The restore is staged now and applied the next time the application starts. Current data is replaced at that point.</p>
                    {restore.error && <p role="alert" className="mb-2 text-red-400">{(restore.error as Error).message}</p>}
                    <div className="flex gap-2">
                      <button className={btn} onClick={() => setConfirm(null)}>Cancel</button>
                      <button className={btnPrimary} disabled={restore.isPending} onClick={() => restore.mutate(b.file)}>Stage restore</button>
                    </div>
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Exports() {
  const instances = useInstances();
  const storeInstance = useSelection((s) => s.instanceId);
  const [picked, setPicked] = useState<string | null>(null);
  const list = instances.data ?? [];
  const iid = picked && list.some((i) => i.id === picked) ? picked : (storeInstance ?? list[0]?.id ?? null);
  return (
    <div>
      <label className="mb-2 block text-xs text-muted">
        <span className="mb-1 block">Instance</span>
        <select className={`${input} max-w-xs`} value={iid ?? ""} onChange={(e) => setPicked(e.target.value)}>
          {list.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
      </label>
      <table className="text-xs">
        <tbody>
          {EXPORT_KINDS.map((k) => (
            <tr key={k}>
              <td className="py-0.5 pr-4 capitalize">{k}</td>
              {(["csv", "json"] as const).map((f) => (
                <td key={f} className="pr-3">
                  <a href={exportUrl(k, f, iid)} download className="inline-flex items-center gap-1 text-accent hover:underline" aria-label={`Download ${k} as ${f.toUpperCase()}`}>
                    <Download size={11} /> {f.toUpperCase()}
                  </a>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const H = ({ children }: { children: string }) => <h3 className="mb-2 mt-1 text-xs font-semibold uppercase tracking-wider text-muted">{children}</h3>;

export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const settings = useSettings();
  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="space-y-5">
        <section><H>Appearance</H><ThemePicker /><TipsSetting /></section>
        <section>
          <H>Scheduled scans</H>
          {settings.isLoading && <div className="text-xs text-muted">Loading…</div>}
          {settings.error && <div role="alert" className="text-xs text-red-400">Failed to load settings: {(settings.error as Error).message}</div>}
          {settings.data && (
            <>
              <ScheduleForm initial={settings.data.scheduled_scan} />
              {settings.data.data_dir && <p className="mt-2 text-[11px] text-muted">Data directory: <span className="font-mono">{settings.data.data_dir}</span></p>}
            </>
          )}
        </section>
        <section><H>Backups</H><Backups /></section>
        <section><H>Export</H><Exports /></section>
      </div>
    </Modal>
  );
}

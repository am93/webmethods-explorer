import { useState } from "react";
import { AlertTriangle, KeyRound, Loader2, PlugZap } from "lucide-react";
import { ApiError } from "../../api/http";
import type { InstanceOut } from "../../api/managementTypes";
import { useSaveInstance, useTestInstance } from "../../hooks/useInstances";
import { Field, btn, btnPrimary, input } from "./Modal";
import DiagnosticsPanel from "./DiagnosticsPanel";
import { TestResultView } from "./TestResultView";
import { draftFromInstance, emptyDraft, toPayload, validateDraft, type DraftErrors, type InstanceDraft } from "./validation";

export default function InstanceForm({ instance, onDone, onCancel }: { instance?: InstanceOut; onDone: (saved: InstanceOut) => void; onCancel: () => void }) {
  const editing = !!instance;
  const [draft, setDraft] = useState<InstanceDraft>(() => (instance ? draftFromInstance(instance) : emptyDraft()));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [showEnv, setShowEnv] = useState(!!draft.credentialEnv);
  const save = useSaveInstance();
  const test = useTestInstance();
  const set = <K extends keyof InstanceDraft>(k: K, v: InstanceDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const fixture = draft.source === "fixture";
  const folder = draft.source === "folder";

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const errs = validateDraft(draft, { editing });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setServerError(null);
    const body = toPayload(draft);
    // The password is write-only: drop it from component state as soon as it is on its way.
    setDraft((d) => ({ ...d, password: "" }));
    save.mutate(
      { id: instance?.id, body },
      {
        onSuccess: onDone,
        onError: (err) => {
          if (err instanceof ApiError && err.status === 503) {
            setShowEnv(true);
            setServerError("The OS keyring is not available on this machine, so the password cannot be stored. Set the name of an environment variable that holds the password (credential_env) and save again.");
          } else if (err instanceof ApiError && err.status === 422) {
            setServerError(`The server rejected the input: ${err.detail}`);
          } else {
            setServerError((err as Error).message);
          }
        },
      },
    );
  };

  return (
    <form onSubmit={submit} noValidate aria-label={editing ? "Edit instance" : "Add instance"} className="space-y-3">
      <Field label="Name" error={errors.name}>
        <input className={input} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. DEV Integration Server" />
      </Field>

      <fieldset className="flex gap-4 text-xs">
        <legend className="sr-only">Source</legend>
        <label className="flex items-center gap-1.5"><input type="radio" name="source" checked={draft.source === "is"} onChange={() => set("source", "is")} /> Integration Server (REST)</label>
        <label className="flex items-center gap-1.5"><input type="radio" name="source" checked={folder} onChange={() => set("source", "folder")} /> Local folder (copy of packages)</label>
        <label className="flex items-center gap-1.5"><input type="radio" name="source" checked={fixture} onChange={() => set("source", "fixture")} /> Demo (fixture) source</label>
      </fieldset>

      {folder ? (
        <>
          <Field
            label="Packages folder"
            error={errors.folderPath}
            hint="A copy of the Integration Server Packages folder (each package has a manifest.v3), or a single package. It is only read, never changed. No server connection is made."
          >
            <input className={`${input} font-mono`} value={draft.folderPath} onChange={(e) => set("folderPath", e.target.value)} placeholder={"D:\\Dev\\repo\\IS\\Packages"} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Scan only packages (optional)" hint="Comma-separated patterns, e.g. Acme*, Billing*">
              <input className={`${input} font-mono`} value={draft.packagesInclude} onChange={(e) => set("packagesInclude", e.target.value)} />
            </Field>
            <Field label="Skip packages (optional)" hint="e.g. Wm*, Default">
              <input className={`${input} font-mono`} value={draft.packagesExclude} onChange={(e) => set("packagesExclude", e.target.value)} />
            </Field>
          </div>
        </>
      ) : fixture ? (
        <Field label="Fixture directory" error={errors.fixtureDir} hint="Offline demo: reads recorded Integration Server responses from this directory instead of connecting.">
          <input className={`${input} font-mono`} value={draft.fixtureDir} onChange={(e) => set("fixtureDir", e.target.value)} placeholder="/path/to/fixtures" />
        </Field>
      ) : (
        <>
          <div className="grid grid-cols-[6rem_1fr_6rem] gap-2">
            <Field label="Protocol">
              <select className={input} value={draft.protocol} onChange={(e) => set("protocol", e.target.value as "http" | "https")}>
                <option value="http">http</option>
                <option value="https">https</option>
              </select>
            </Field>
            <Field label="Host" error={errors.host}>
              <input className={input} value={draft.host} onChange={(e) => set("host", e.target.value)} placeholder="is-dev.example.com" />
            </Field>
            <Field label="Port" error={errors.port}>
              <input className={input} inputMode="numeric" value={draft.port} onChange={(e) => set("port", e.target.value)} />
            </Field>
          </div>
          <Field label="Username" error={errors.username}>
            <input className={input} autoComplete="off" value={draft.username} onChange={(e) => set("username", e.target.value)} />
          </Field>
          <Field
            label="Password"
            error={errors.password}
            hint={
              instance?.has_credentials ? (
                <span className="flex items-center gap-1"><KeyRound size={11} /> Stored in OS keyring. Leave empty to keep it.</span>
              ) : (
                "Saved to the OS keyring; never shown again."
              )
            }
          >
            <input className={input} type="password" autoComplete="new-password" value={draft.password} onChange={(e) => set("password", e.target.value)} />
          </Field>
          {showEnv ? (
            <Field label="Credential environment variable" error={errors.credentialEnv} hint="Fallback when no OS keyring is available: the server reads the password from this environment variable. When set, the password field is ignored.">
              <input className={`${input} font-mono`} value={draft.credentialEnv} onChange={(e) => set("credentialEnv", e.target.value)} placeholder="WM_IS_DEV_PASSWORD" />
            </Field>
          ) : (
            <button type="button" onClick={() => setShowEnv(true)} className="text-[11px] text-accent hover:underline">No OS keyring? Use an environment variable instead</button>
          )}
          <div className="grid grid-cols-[1fr_8rem] gap-2">
            <Field label="CA bundle path (optional)" hint="PEM file used to verify the server certificate.">
              <input className={`${input} font-mono`} value={draft.caBundlePath} onChange={(e) => set("caBundlePath", e.target.value)} />
            </Field>
            <Field label="Timeout (s)" error={errors.timeoutS}>
              <input className={input} inputMode="numeric" value={draft.timeoutS} onChange={(e) => set("timeoutS", e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Scan only packages (optional)" hint="Comma-separated patterns, e.g. Acme*, Billing*">
              <input className={`${input} font-mono`} value={draft.packagesInclude} onChange={(e) => set("packagesInclude", e.target.value)} />
            </Field>
            <Field label="Skip packages (optional)" hint="e.g. Wm*, Default — useful on very large servers">
              <input className={`${input} font-mono`} value={draft.packagesExclude} onChange={(e) => set("packagesExclude", e.target.value)} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={draft.verifyTls} onChange={(e) => set("verifyTls", e.target.checked)} /> Verify TLS certificate
          </label>
          {!draft.verifyTls && (
            <div role="alert" className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              Certificate verification is disabled. Credentials may be sent to an impostor; use a CA bundle instead where possible.
            </div>
          )}
        </>
      )}

      {serverError && <div role="alert" className="rounded border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-300">{serverError}</div>}

      {instance && !fixture && (
        <div>
          <button type="button" className={btn} disabled={test.isPending} onClick={() => test.mutate(instance.id)}>
            {test.isPending ? <Loader2 size={13} className="animate-spin" /> : <PlugZap size={13} />} Test connection
          </button>
          <span className="ml-2 text-[11px] text-muted">Tests the saved settings.</span>
          {test.data && <TestResultView result={test.data} />}
          {test.error && <div role="alert" className="mt-2 text-xs text-red-400">Test failed: {(test.error as Error).message}</div>}
          <DiagnosticsPanel instanceId={instance.id} folder={folder} />
        </div>
      )}

      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <button type="button" className={btn} onClick={onCancel}>Cancel</button>
        <button type="submit" className={btnPrimary} disabled={save.isPending}>
          {save.isPending && <Loader2 size={13} className="animate-spin" />} {editing ? "Save changes" : "Add instance"}
        </button>
      </div>
    </form>
  );
}

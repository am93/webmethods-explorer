import { useState } from "react";
import { FolderSearch, Loader2 } from "lucide-react";
import { ApiError } from "../../api/http";
import type { InstanceOut } from "../../api/managementTypes";
import { useSaveInstance, useTestInstance } from "../../hooks/useInstances";
import { Field, btn, btnPrimary, input } from "./Modal";
import DiagnosticsPanel from "./DiagnosticsPanel";
import { TestResultView } from "./TestResultView";
import { MAX_CONCURRENCY, MIN_CONCURRENCY, draftFromInstance, emptyDraft, toPayload, validateDraft, type DraftErrors, type InstanceDraft } from "./validation";

export default function InstanceForm({ instance, onDone, onCancel }: { instance?: InstanceOut; onDone: (saved: InstanceOut) => void; onCancel: () => void }) {
  const editing = !!instance;
  const [draft, setDraft] = useState<InstanceDraft>(() => (instance ? draftFromInstance(instance) : emptyDraft()));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const save = useSaveInstance();
  const test = useTestInstance();
  const set = <K extends keyof InstanceDraft>(k: K, v: InstanceDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const errs = validateDraft(draft);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setServerError(null);
    save.mutate(
      { id: instance?.id, body: toPayload(draft) },
      {
        onSuccess: onDone,
        onError: (err) => {
          if (err instanceof ApiError && err.status === 422) setServerError(`The server rejected the input: ${err.detail}`);
          else setServerError((err as Error).message);
        },
      },
    );
  };

  return (
    <form onSubmit={submit} noValidate aria-label={editing ? "Edit instance" : "Add instance"} className="space-y-3">
      <Field label="Name" error={errors.name}>
        <input className={input} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. DEV packages" />
      </Field>
      <Field
        label="Packages folder"
        error={errors.folderPath}
        hint="A copy of the Integration Server Packages folder (each package has a manifest.v3), or a single package. It is only read, never changed."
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

      <Field
        label="Parallel packages"
        error={errors.concurrency}
        hint="How many packages are read at the same time (1-16, default 4). More is faster on SSDs and network drives with many small files, but uses more disk and CPU. Use 1 if the disk is slow or antivirus makes scanning unstable."
      >
        <input
          type="number" inputMode="numeric" min={MIN_CONCURRENCY} max={MAX_CONCURRENCY} step={1}
          className={`${input} w-24 font-mono`} value={draft.concurrency}
          onChange={(e) => set("concurrency", e.target.value)}
        />
      </Field>

      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={draft.analyzeCode} onChange={(e) => set("analyzeCode", e.target.checked)} />
        <span>
          Also search Java sources and adapter/trigger files for references to known services
          <span className="block text-[11px] text-muted">
            Text search for names that exist in the inventory; results are marked as inferred. Calls built at runtime are not found. Slower scan.
          </span>
        </span>
      </label>

      {serverError && <div role="alert" className="rounded border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-300">{serverError}</div>}

      {instance && (
        <div>
          <button type="button" className={btn} disabled={test.isPending} onClick={() => test.mutate(instance.id)}>
            {test.isPending ? <Loader2 size={13} className="animate-spin" /> : <FolderSearch size={13} />} Test folder
          </button>
          <span className="ml-2 text-[11px] text-muted">Tests the saved settings.</span>
          {test.data && <TestResultView result={test.data} />}
          {test.error && <div role="alert" className="mt-2 text-xs text-red-400">Test failed: {(test.error as Error).message}</div>}
          <DiagnosticsPanel instanceId={instance.id} />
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

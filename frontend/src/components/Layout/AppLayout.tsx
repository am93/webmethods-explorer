import { useState, type ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { Info, Network, RefreshCw, Server, Settings } from "lucide-react";
import { useVersion } from "../../hooks/useVersion";
import { dialogStore } from "../Instances/dialogStore";
import ManagementDialogs from "../Settings/ManagementDialogs";
import ShutdownControl from "../Shutdown/ShutdownControl";

function Handle() {
  return <Separator className="w-px bg-line transition-colors hover:bg-accent data-[separator=active]:bg-accent" />;
}

function PanelHeader({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-9 items-center border-b border-line px-3 text-xs font-medium uppercase tracking-wider text-muted">
      {children}
    </div>
  );
}

function About({ onClose }: { onClose: () => void }) {
  const { data } = useVersion();
  return (
    <div role="dialog" aria-label="About" className="absolute right-3 top-12 z-10 w-72 rounded-md border border-line bg-panel p-4 text-sm shadow-xl">
      <div className="mb-2 font-semibold">webMethods Explorer</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs">
        <dt className="text-muted">Version</dt><dd>{data?.version ?? "…"}</dd>
        <dt className="text-muted">Build</dt><dd>{data?.build_date ?? "…"}</dd>
        <dt className="text-muted">Commit</dt><dd>{data?.git_commit ?? "…"}</dd>
      </dl>
      <button onClick={onClose} className="mt-3 text-xs text-accent hover:underline">Close</button>
    </div>
  );
}

export interface AppLayoutProps {
  browser: ReactNode;
  graph: ReactNode;
  details: ReactNode;
  /** Optional header control next to the title (the "Explorer | Release check | Changes" view toggle). */
  viewToggle?: ReactNode;
  /**
   * Optional other top-level views. The explorer panels stay mounted (hidden) while one of them is shown, so their
   * state (graph seeds, selection, expanded tree) survives switching back.
   */
  altViews?: { explorerPanelId: string; explorerLabelledBy: string; views: AltView[] };
}

export interface AltView {
  key: string;
  show: boolean;
  panelId: string;
  labelledBy: string;
  content: ReactNode;
}

export default function AppLayout({ browser, graph, details, viewToggle, altViews }: AppLayoutProps) {
  const [about, setAbout] = useState(false);
  const altShown = altViews?.views.some((v) => v.show) ?? false;
  return (
    <div className="relative flex h-full flex-col">
      <header className="flex h-11 items-center gap-2 border-b border-line bg-panel px-3">
        <Network size={18} className="text-accent" />
        <span className="text-sm font-semibold">webMethods Explorer</span>
        <span className="ml-2 text-xs text-muted">read-only dependency explorer</span>
        {viewToggle}
        <div className="ml-auto flex items-center gap-1">
          <button aria-label="Instances" title="Instances" onClick={() => dialogStore.open("instances")} className="rounded p-1.5 text-muted hover:bg-line hover:text-ink">
            <Server size={16} />
          </button>
          <button aria-label="Scans" title="Scans" onClick={() => dialogStore.open("scans")} className="rounded p-1.5 text-muted hover:bg-line hover:text-ink">
            <RefreshCw size={16} />
          </button>
          <button aria-label="Settings" title="Settings" onClick={() => dialogStore.open("settings")} className="rounded p-1.5 text-muted hover:bg-line hover:text-ink">
            <Settings size={16} />
          </button>
        </div>
        <button aria-label="About" onClick={() => setAbout((v) => !v)} className="rounded p-1.5 text-muted hover:bg-line hover:text-ink">
          <Info size={16} />
        </button>
        <ShutdownControl />
      </header>
      {about && <About onClose={() => setAbout(false)} />}
      <ManagementDialogs />
      <div
        className="flex min-h-0 flex-1"
        id={altViews?.explorerPanelId}
        role={altViews ? "tabpanel" : undefined}
        aria-labelledby={altViews?.explorerLabelledBy}
        hidden={altShown || undefined}
      >
        <Group orientation="horizontal" className="flex-1">
          <Panel defaultSize="22%" minSize="14%" className="flex flex-col bg-panel">
            <PanelHeader>Packages</PanelHeader>
            <div className="min-h-0 flex-1 overflow-auto">{browser}</div>
          </Panel>
          <Handle />
          <Panel minSize="30%" className="flex flex-col">
            <PanelHeader>Dependency graph</PanelHeader>
            <div className="min-h-0 flex-1">{graph}</div>
          </Panel>
          <Handle />
          <Panel defaultSize="24%" minSize="14%" className="flex flex-col bg-panel">
            <PanelHeader>Details</PanelHeader>
            <div className="min-h-0 flex-1 overflow-auto">{details}</div>
          </Panel>
        </Group>
      </div>
      {altViews?.views.map((v) => (
        <div key={v.key} id={v.panelId} role="tabpanel" aria-labelledby={v.labelledBy} hidden={!v.show} className="min-h-0 flex-1">
          {v.content}
        </div>
      ))}
    </div>
  );
}

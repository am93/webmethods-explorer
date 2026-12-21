import { useState, type ReactNode } from "react";
import type { AppLayoutProps } from "../Layout/AppLayout";
import ChangesView from "../Changes";
import ReleaseCheckView from "./index";
import ViewToggle, { viewPanelId, viewTabId } from "./ViewToggle";
import { useAppView, type AppView } from "./viewStore";

/** Mounted from its first visit on (no request at start-up), then kept while hidden, like the explorer. */
function useVisited(view: AppView, id: AppView): boolean {
  const [visited, setVisited] = useState(false);
  if (view === id && !visited) setVisited(true);
  return visited || view === id;
}

/**
 * AppLayout props that register the other top-level views ("Release check", "Changes"): the header toggle and the
 * views. Each view is mounted on its first visit and then kept, like the explorer, while hidden.
 */
export function useAppViewProps(): Pick<AppLayoutProps, "viewToggle" | "altViews"> {
  const view = useAppView();
  const releaseMounted = useVisited(view, "release");
  const changesMounted = useVisited(view, "changes");
  const alt = (id: AppView, mounted: boolean, content: ReactNode) => ({
    key: id,
    show: view === id,
    panelId: viewPanelId(id),
    labelledBy: viewTabId(id),
    content: mounted ? content : null,
  });
  return {
    viewToggle: <ViewToggle />,
    altViews: {
      explorerPanelId: viewPanelId("explorer"),
      explorerLabelledBy: viewTabId("explorer"),
      views: [alt("release", releaseMounted, <ReleaseCheckView />), alt("changes", changesMounted, <ChangesView />)],
    },
  };
}

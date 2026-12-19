import { useState } from "react";
import type { AppLayoutProps } from "../Layout/AppLayout";
import ReleaseCheckView from "./index";
import ViewToggle, { viewPanelId, viewTabId } from "./ViewToggle";
import { useAppView } from "./viewStore";

/**
 * AppLayout props that register the "Release check" view: the header toggle and the second view. The release view
 * is mounted on its first visit (no pool request at start-up) and then kept, like the explorer, while hidden.
 */
export function useReleaseViewProps(): Pick<AppLayoutProps, "viewToggle" | "altView"> {
  const view = useAppView();
  const [visited, setVisited] = useState(false);
  if (view === "release" && !visited) setVisited(true);
  return {
    viewToggle: <ViewToggle />,
    altView: {
      show: view === "release",
      panelId: viewPanelId("release"),
      labelledBy: viewTabId("release"),
      explorerPanelId: viewPanelId("explorer"),
      explorerLabelledBy: viewTabId("explorer"),
      content: visited || view === "release" ? <ReleaseCheckView /> : null,
    },
  };
}

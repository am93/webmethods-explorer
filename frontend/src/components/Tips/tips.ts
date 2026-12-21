import { EXPAND_ALL_LIMIT } from "../../stores/graphStore";

/** shortcut = keyboard; graph = handling the dependency graphs; general = everything else. */
export type TipCategory = "shortcut" | "graph" | "general";

export interface Tip {
  id: string;
  category: TipCategory;
  text: string;
  /** Keys shown as key caps above the text (purely visual; the text says the same). */
  keys?: string[];
}

/**
 * Usage tips. Every tip describes behaviour that exists in the code (see the report of the tip-of-the-day task for
 * the file that proves each one). Use generic example data only (tickets like XYZ-1234).
 */
export const TIPS: readonly Tip[] = [
  // Keyboard
  { id: "tree-arrows", category: "shortcut", keys: ["↑", "↓", "←", "→"],
    text: "In the package tree, ↑ and ↓ move between rows, → opens a package or folder and ← closes it or jumps to its parent. Home and End go to the first and last row." },
  { id: "tree-select-all", category: "shortcut", keys: ["Ctrl/Cmd", "A"],
    text: "With the package tree focused, Ctrl+A (Cmd+A on Mac) selects every asset currently shown in the tree." },
  { id: "tree-shift-arrows", category: "shortcut", keys: ["Shift", "↑/↓"],
    text: "Hold Shift while pressing ↑ or ↓ in the package tree to extend the asset selection row by row." },
  { id: "tree-enter", category: "shortcut", keys: ["Enter", "Space"],
    text: "In the package tree, Enter or Space opens or closes the focused package or folder, or selects the focused asset and shows its details." },
  { id: "tree-menu-key", category: "shortcut", keys: ["Menu"],
    text: "Press the context-menu key on a focused asset in the tree to open its actions (add to graph, show details, copy qualified name). Escape closes the menu." },
  { id: "pool-ctrl-enter", category: "shortcut", keys: ["Ctrl/Cmd", "Enter"],
    text: "In Release check, Ctrl+Enter (Cmd+Enter on Mac) in the pool box adds the pasted tickets to the pool." },
  { id: "view-toggle-keys", category: "shortcut", keys: ["←", "→"],
    text: "Focus the Explorer | Release check switch in the header and use ← / → (or Home / End) to change the view. The List | Graph tabs of a release check work the same way." },
  { id: "escape-dialogs", category: "shortcut", keys: ["Esc"],
    text: "Escape closes the Settings, Scans and Instances dialogs." },
  { id: "changes-range-keys", category: "shortcut", keys: ["Shift", "↑/↓"],
    text: "In the Changes commit list, click a commit, then Shift-click another (or press Shift+↑/↓) to select a range. Both commits are included." },
  { id: "release-node-keys", category: "shortcut", keys: ["Tab", "Enter"],
    text: "In the release graph, Tab to an affected package and press Enter or Space to show only its findings in the List tab; press it again to clear." },

  // Graph handling
  { id: "graph-multiselect", category: "graph", keys: ["Shift", "Click"],
    text: "Select several boxes in the dependency graph: Shift-click them (or Ctrl-click; Cmd-click on Mac). The same click on a selected box removes it from the selection." },
  { id: "graph-box-select", category: "graph", keys: ["Shift", "Drag"],
    text: "Hold Shift and drag over an empty part of the dependency graph to select every box inside the rectangle." },
  { id: "graph-highlight", category: "graph",
    text: "Selecting a box highlights everything it depends on and everything that depends on it; the rest fades. Click an empty spot of the canvas to clear the selection." },
  { id: "graph-chevron", category: "graph",
    text: "The › arrow on a package box (or a double-click on it) shows the related assets that link it to its neighbouring packages. Only the clicked package opens; click again to hide them." },
  { id: "graph-context-menu", category: "graph",
    text: "Right-click a package box in the graph to expand or collapse its outgoing or incoming dependencies, or to show all of its assets." },
  { id: "graph-drag", category: "graph",
    text: "Drag boxes to rearrange the graph. Layout, Reset, \u201cResize to text\u201d and a change of direction or filters put them back in place." },
  { id: "graph-resize", category: "graph",
    text: "Select a box to show its resize handles. “Resize to text” in the graph toolbar widens every box to fit its title." },
  { id: "graph-zoom", category: "graph",
    text: "Scroll to zoom and drag the empty canvas to pan. “Fit” in the toolbar, or the buttons at the bottom left of the graph, bring everything back into view." },
  { id: "graph-double-click-zoom", category: "graph",
    text: "Double-click an empty part of the dependency graph to zoom in there." },
  { id: "graph-minimap", category: "graph",
    text: "The minimap in the corner of the dependency graph can be dragged to pan and scrolled to zoom." },
  { id: "graph-edge-info", category: "graph",
    text: "Click a line in the dependency graph to see its relationship type, how many references it stands for, its evidence and its resolution." },
  { id: "graph-expand-all", category: "graph",
    text: `“Expand all” shows the assets of up to ${EXPAND_ALL_LIMIT} packages at once; use the package's right-click menu to show or hide the assets of one package.` },
  { id: "graph-direction", category: "graph",
    text: "The graph toolbar switches between left-right and top-down layout and limits the graph to dependencies or dependents, with a depth of 1 to 10." },
  { id: "graph-filters", category: "graph",
    text: "“Filters” in the graph toolbar narrows the graph by asset type, package, relationship, evidence, confidence and resolution." },

  // General
  { id: "tree-double-click", category: "general",
    text: "Double-click an asset in the package tree to add it to the graph." },
  { id: "tree-multiselect", category: "general",
    text: "In the tree, Ctrl-click (Cmd-click on Mac) toggles assets and Shift-click selects a range. Right-click one of the selected assets to add them all to the graph." },
  { id: "add-package", category: "general",
    text: "Right-click a package in the tree and choose “Add package to graph” to see it with the packages it uses and the packages that use it." },
  { id: "ticket-filter", category: "general",
    text: "Type a ticket such as XYZ-1234 into the Ticket box to show only packages and assets with that ticket, then add all of those packages to the graph in one click." },
  { id: "details-ticket", category: "general",
    text: "Click a ticket in an asset's details to filter the package tree and search by that ticket." },
  { id: "search-actions", category: "general",
    text: "Hover a search result for quick actions: open its details, reveal it in the tree or add it to the graph." },
  { id: "copy-names", category: "general",
    text: "Right-click selected assets in the tree and choose “Copy qualified name” to copy their full names, one per line." },
  { id: "group-by-type", category: "general",
    text: "“Group by type” above the package tree groups the assets of each folder by asset type." },
  { id: "package-sort", category: "general",
    text: "Sort the package list by name, asset count, last scan, dependency issues or version, and show only packages with dependency issues or never scanned." },
  { id: "graph-levels", category: "general",
    text: "Switch the graph between “By package” and “By asset” above the graph; “Clear graph” empties both views." },
  { id: "release-check", category: "general",
    text: "Release check compares a new ticket with a pool of reference tickets. Paste the pool tickets separated by spaces, commas, semicolons or new lines." },
  { id: "release-open", category: "general",
    text: "In a release check result, \u201cOpen in explorer\u201d on a finding jumps to that entity in the Explorer." },
  { id: "changes-graph", category: "general",
    text: "In the Changes graph, double-click a package to show its changed entities, or a scanned entity to open it in the Explorer. Dashed boxes are ghosts (not in the last scan)." },
  { id: "themes", category: "general",
    text: "Settings → Appearance offers several colour themes, or System to follow your operating system." },
  { id: "scheduled-scans", category: "general",
    text: "Settings → Scheduled scans runs incremental or full scans automatically at an interval you choose." },
  { id: "backups", category: "general",
    text: "Settings → Backups creates a backup of the application data. A restore is applied the next time the application starts." },
  { id: "exports", category: "general",
    text: "Settings → Export downloads packages, assets, dependencies, unresolved references and scans as CSV or JSON." },
  { id: "rescan-code", category: "general",
    text: "In Scans, “Re-scan code only” repeats just the search of Java and similar files for references, without re-reading the packages." },
  { id: "resize-panels", category: "general",
    text: "Drag the thin lines between the Packages, Dependency graph and Details panels to resize them." },
];

/** One tip, chosen with `rng` (defaults to Math.random; tests inject their own). */
export function pickTip(list: readonly Tip[] = TIPS, rng: () => number = Math.random): Tip {
  const i = Math.min(list.length - 1, Math.max(0, Math.floor(rng() * list.length)));
  return list[i];
}

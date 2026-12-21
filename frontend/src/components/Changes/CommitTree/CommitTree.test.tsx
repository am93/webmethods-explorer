import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import CommitTree, { SELECTION_HELP } from "./index";
import { computeLanes, type LaneCommit } from "./lanes";
import { rangeCount, relativeDate, selectedShas, selectionSummary } from "./selection";
import { gitStore } from "../../../stores/gitStore";
import { MOCK_SHAS as S, mockGitApi } from "../mockGit";
import type { CommitOut, GitStatusOut } from "../../../api/gitTypes";

const c = (sha: string, ...parents: string[]): LaneCommit => ({ sha, parents });
const pick = <K extends string>(r: Record<K, unknown>, ...keys: K[]) => Object.fromEntries(keys.map((k) => [k, r[k]]));

/** Main line c5 <- docs <- c4 <- c3 with the side line s1 <- s2 merged by `merge` (as in the mock). */
const MERGE_HISTORY = [
  c(S.merge, S.c5, S.s2), c(S.c5, S.docs), c(S.s2, S.s1), c(S.s1, S.c4), c(S.docs, S.c4), c(S.c4, S.c3), c(S.c3),
];

describe("computeLanes", () => {
  test("linear history: one column, each dot continues the line of its child", () => {
    const { rows, width } = computeLanes([c("a", "b"), c("b", "c"), c("c")]);
    expect(width).toBe(1);
    expect(rows.map((r) => pick(r, "col", "mergeIn", "branchOut", "through", "stub"))).toEqual([
      { col: 0, mergeIn: [], branchOut: [0], through: [], stub: false },
      { col: 0, mergeIn: [0], branchOut: [0], through: [], stub: false },
      { col: 0, mergeIn: [0], branchOut: [], through: [], stub: false },
    ]);
  });

  test("branch and merge: the side line gets a second column and joins the main line at the fork", () => {
    const { rows, width } = computeLanes(MERGE_HISTORY);
    expect(width).toBe(2);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 1, 1, 0, 0, 0]);
    expect(rows[0].branchOut).toEqual([0, 1]); // the merge opens both lines
    expect(rows[1].through).toEqual([1]); // c5 next to the side line
    expect(rows[2]).toMatchObject({ mergeIn: [1], through: [0], branchOut: [1] }); // s2
    expect(rows[4]).toMatchObject({ mergeIn: [0], through: [1], branchOut: [0] }); // docs
    expect(rows[5]).toMatchObject({ mergeIn: [0, 1], branchOut: [0] }); // c4: both lines meet
  });

  test("octopus merge over the lane cap degrades to a stub", () => {
    const { rows, width } = computeLanes([c("o", "p1", "p2", "p3"), c("p1"), c("p2"), c("p3")], { maxLanes: 2 });
    expect(width).toBe(2);
    expect(rows[0]).toMatchObject({ col: 0, branchOut: [0, 1], stub: true });
    expect(rows[3].col).toBeLessThan(2);
  });

  test("octopus within the cap gets a column per parent", () => {
    const { rows, width } = computeLanes([c("o", "p1", "p2", "p3"), c("p1"), c("p2"), c("p3")]);
    expect(width).toBe(3);
    expect(rows[0].branchOut).toEqual([0, 1, 2]);
    expect(rows.slice(1).map((r) => r.col)).toEqual([0, 1, 2]);
  });

  test("a new tip with every column taken goes to an overflow column, never onto a line", () => {
    const { rows, width } = computeLanes([c("m", "p1", "p2"), c("z", "p1"), c("p1"), c("p2")], { maxLanes: 2 });
    expect(rows[1]).toMatchObject({ col: 2, capped: true, through: [0, 1], branchOut: [], stub: true });
    expect(rows[1].through).not.toContain(rows[1].col);
    expect(width).toBe(3);
    expect(rows.filter((r) => r.capped)).toHaveLength(1);
  });

  test("lanes across two pages: open to the bottom while more follow, joined once the next page is loaded", () => {
    const page1 = [c("a", "b"), c("b", "x", "y")];
    const page2 = [c("x", "z"), c("y", "z"), c("z")];
    const first = computeLanes(page1, { openEnded: true });
    expect(first.rows[1]).toMatchObject({ branchOut: [0, 1], stub: false });
    const both = computeLanes([...page1, ...page2]);
    expect(both.rows.slice(0, 2)).toEqual(first.rows); // loading a page does not move the rows above
    expect(both.rows[2]).toMatchObject({ col: 0, mergeIn: [0], through: [1] });
    expect(both.rows[3]).toMatchObject({ col: 1, mergeIn: [1], through: [0] });
    expect(both.rows[4]).toMatchObject({ col: 0, mergeIn: [0, 1], branchOut: [] });
  });

  test("a parent not in the list: a stub, or an open lane while more pages follow", () => {
    expect(computeLanes([c("a", "x")]).rows[0]).toMatchObject({ branchOut: [], stub: true });
    expect(computeLanes([c("a", "x")], { openEnded: true }).rows[0]).toMatchObject({ branchOut: [0], stub: false });
    // a filtered list: children not listed, parents not listed; dots stay in column 0 without lines
    const flat = computeLanes([c("a", "x"), c("b", "y")], { flat: true });
    expect(flat.rows.map((r) => [r.col, r.branchOut.length, r.mergeIn.length])).toEqual([[0, 0, 0], [0, 0, 0]]);
  });
});

describe("selection helpers", () => {
  test("a range highlights what older^..newer brings in, both ends included", () => {
    const range = (anchor: string, head: string) => ({ kind: "range" as const, anchor, head });
    // main-line range c4..c5: the side line (merged later) is not part of it
    expect(selectedShas(MERGE_HISTORY, range(S.c4, S.c5))).toEqual(new Set([S.c5, S.docs, S.c4]));
    // from the merge down to c4: everything between
    expect(selectedShas(MERGE_HISTORY, range(S.merge, S.c4)).size).toBe(6);
    // by position (filtered list) and with an end not loaded
    expect(selectedShas(MERGE_HISTORY, range(S.c4, S.c5), true).size).toBe(5);
    expect(selectedShas(MERGE_HISTORY, range("zzz", S.c5))).toEqual(new Set(["zzz", S.c5]));
    expect(selectedShas(MERGE_HISTORY, { kind: "commit", sha: S.s1 })).toEqual(new Set([S.s1]));
  });

  test("a range is counted only in the unfiltered list with both ends loaded", () => {
    const range = { kind: "range" as const, anchor: S.c4, head: S.c5 };
    expect(rangeCount(MERGE_HISTORY, range, false)).toBe(3);
    expect(rangeCount(MERGE_HISTORY, range, true)).toBeUndefined();
    expect(rangeCount(MERGE_HISTORY, { ...range, anchor: "zzz" }, false)).toBeUndefined();
    expect(rangeCount(MERGE_HISTORY, { kind: "commit", sha: S.c4 }, false)).toBeUndefined();
  });

  test("summary and relative dates", () => {
    expect(selectionSummary({ kind: "none" })).toBe("No commit selected");
    expect(selectionSummary({ kind: "commit", sha: "a" })).toBe("1 commit selected");
    expect(selectionSummary({ kind: "range", anchor: "a", head: "b" }, 3)).toBe("3 commits selected");
    expect(selectionSummary({ kind: "range", anchor: "a", head: "b" })).toBe("A range of commits selected");
    const now = Date.parse("2026-12-21T12:00:00Z");
    expect(relativeDate("2026-12-21T11:59:30Z", now)).toBe("just now");
    expect(relativeDate("2026-12-21T11:15:00Z", now)).toBe("45 min ago");
    expect(relativeDate("2026-12-21T07:00:00+00:00", now)).toBe("5 h ago");
    expect(relativeDate("2026-12-18T12:00:00Z", now)).toBe("3 d ago");
    expect(relativeDate("2026-09-01T12:00:00Z", now)).toBe("3 mo ago");
    expect(relativeDate("2024-01-01T12:00:00Z", now)).toBe("2 y ago");
    expect(relativeDate("", now)).toBe("");
  });
});

const STATUS: GitStatusOut = {
  is_repo: true, error: null, message: null, prefix: "", head: S.merge, branch: "develop", detached: false, shallow: false,
  partial: false, single_package: null, last_scan: { id: "s", kind: "full", status: "succeeded", ended_at: "2026-12-01T00:00:00Z" },
  warnings: [],
} as GitStatusOut;

const renderTree = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CommitTree instanceId="inst-1" status={STATUS} />
    </QueryClientProvider>,
  );

describe("CommitTree", () => {
  beforeEach(() => {
    gitStore.reset();
    window.history.replaceState(null, "", "/?mockGit=1");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  test("rows: short sha, subject, author, relative date, the full message in the title; a merge is a ring", async () => {
    renderTree();
    const list = await screen.findByRole("listbox", { name: "Commits" });
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength((await mockGitApi.commits("i")).total);
    const c3 = options.find((o) => o.textContent?.includes("Remove legacySubmit"))!;
    expect(c3).toHaveTextContent(S.c3.slice(0, 7));
    expect(c3).toHaveTextContent("John Doe");
    expect(c3).toHaveTextContent(/ago$/);
    expect(c3.title).toContain("It was deprecated for two releases.");
    const docs = options.find((o) => o.textContent?.includes("Update the README"))!;
    expect(docs.className).not.toContain("opacity");
    expect(within(docs).getByText("Not in the scanned folder")).toHaveClass("sr-only"); // a cue besides colour
    expect(within(docs).getByText("Update the README")).toHaveClass("text-muted");
    expect(docs.title).toContain("Does not touch the scanned folder.");
    expect(list.querySelectorAll("svg path").length).toBeGreaterThan(options.length);
    expect(screen.getByText("Branch")).toHaveTextContent("develop");
    expect(screen.getByText(SELECTION_HELP)).toHaveAttribute("id", list.getAttribute("aria-describedby"));
  });

  test("click selects, shift-click a range (rows between highlighted), Clear empties it", async () => {
    renderTree();
    const list = await screen.findByRole("listbox", { name: "Commits" });
    const option = (text: RegExp) => within(list).getByText(text).closest("[role=option]")!;
    fireEvent.click(option(/Validate order lines/)); // c5
    expect(screen.getByText("1 commit selected")).toBeInTheDocument();
    expect(gitStore.getState().selection).toEqual({ kind: "commit", sha: S.c5 });
    fireEvent.click(option(/Move formatDate/), { shiftKey: true }); // c4
    expect(gitStore.getState().selection).toEqual({ kind: "range", anchor: S.c5, head: S.c4 });
    expect(screen.getByText("3 commits selected")).toBeInTheDocument();
    expect(option(/Update the README/)).toHaveAttribute("aria-selected", "true");
    expect(option(/Add NotifyPkg/)).toHaveAttribute("aria-selected", "false"); // side line: not in the range
    expect(list).toHaveAttribute("aria-multiselectable", "true");
    // the two ends are told apart from the rows between without colour
    expect(option(/Move formatDate/)).toHaveTextContent("range start (older end)");
    expect(option(/Validate order lines/)).toHaveTextContent("range end (newer end)");
    expect(option(/Update the README/)).not.toHaveTextContent(/range (start|end)/);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("No commit selected")).toBeInTheDocument();
    expect(within(list).queryAllByRole("option", { selected: true })).toHaveLength(0);
  });

  test("keyboard: arrows move the focus, Enter selects, Shift+arrows extend the range", async () => {
    renderTree();
    const list = await screen.findByRole("listbox", { name: "Commits" });
    fireEvent.focus(list);
    const active = () => document.getElementById(list.getAttribute("aria-activedescendant")!)!;
    expect(active()).toHaveTextContent("Merge branch");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(active()).toHaveTextContent("Validate order lines");
    fireEvent.keyDown(list, { key: "Enter" });
    expect(gitStore.getState().selection).toEqual({ kind: "commit", sha: S.c5 });
    fireEvent.keyDown(list, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(list, { key: "ArrowDown", shiftKey: true });
    expect(gitStore.getState().selection).toEqual({ kind: "range", anchor: S.c5, head: S.s1 });
    fireEvent.keyDown(list, { key: "ArrowUp" });
    expect(active()).toHaveTextContent("Send the mail");
    expect(gitStore.getState().selection).toMatchObject({ head: S.s1 }); // plain arrows only move the focus
    fireEvent.keyDown(list, { key: "End" });
    fireEvent.keyDown(list, { key: " " });
    expect(gitStore.getState().selection).toMatchObject({ kind: "commit" });
    expect(screen.getByText("1 commit selected")).toBeInTheDocument();
  });

  test("Shift+arrow without a selection starts the range at the focused commit", async () => {
    renderTree();
    const list = await screen.findByRole("listbox", { name: "Commits" });
    fireEvent.focus(list);
    fireEvent.keyDown(list, { key: "ArrowDown", shiftKey: true });
    expect(gitStore.getState().selection).toEqual({ kind: "range", anchor: S.merge, head: S.c5 });
  });

  test("pointer focus does not jump to the first row: the clicked row is selected, nothing scrolls", async () => {
    const scroll = vi.fn();
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      renderTree();
      const list = await screen.findByRole("listbox", { name: "Commits" });
      const row = within(list).getByText(/Write the order through/).closest("[role=option]")!;
      fireEvent.pointerDown(row);
      fireEvent.focus(list); // the browser focuses the listbox on mousedown
      fireEvent.pointerUp(row);
      fireEvent.click(row);
      expect(gitStore.getState().selection).toEqual({ kind: "commit", sha: S.c2 });
      expect(scroll).not.toHaveBeenCalled();
      expect(document.getElementById(list.getAttribute("aria-activedescendant")!)).toBe(row);
      fireEvent.keyDown(list, { key: "ArrowDown" }); // keyboard moves do scroll
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(document.getElementById(list.getAttribute("aria-activedescendant")!)).toHaveTextContent("Log cancellations");
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  test("keyboard focus lands on the selected commit; the focus follows its commit, not its position", async () => {
    gitStore.selectCommit("inst-1", S.c3);
    renderTree();
    const list = await screen.findByRole("listbox", { name: "Commits" });
    fireEvent.focus(list);
    const box = () => screen.getByRole("listbox", { name: "Commits" }); // a new query remounts the list
    const active = () => document.getElementById(box().getAttribute("aria-activedescendant")!);
    expect(active()).toHaveTextContent("Remove legacySubmit");
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter commits by message or sha" }), { target: { value: "xyz-2000" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    expect(active()).toHaveTextContent("Remove legacySubmit"); // same commit, another position
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter commits by message or sha" }), { target: { value: "xyz-1234" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    expect(box()).not.toHaveAttribute("aria-activedescendant"); // the focused commit is filtered out
  });

  test("a range in a filtered list is not counted", async () => {
    renderTree();
    await screen.findByRole("listbox", { name: "Commits" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter commits by message or sha" }), { target: { value: "xyz-2000" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    fireEvent.click(screen.getByText(/Move formatDate/));
    fireEvent.click(screen.getByText(/Write the order through/), { shiftKey: true });
    expect(screen.getByText("A range of commits selected")).toBeInTheDocument();
  });

  test("the filter box filters the history after a pause and hides the lanes", async () => {
    renderTree();
    await screen.findByRole("listbox", { name: "Commits" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter commits by message or sha" }), { target: { value: "xyz-2000" } });
    expect(gitStore.getState().filters.q).toBe(""); // debounced
    await waitFor(() => expect(gitStore.getState().filters.q).toBe("xyz-2000"));
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    expect(screen.getByText(/the graph lines are hidden/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter commits by author" }), { target: { value: "jana" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter commits by author" }), { target: { value: "nobody" } });
    expect(await screen.findByText("No commits match the filter.")).toBeInTheDocument();
  });

  const pageStub = (later: (n: number) => Response) => {
    const mk = (n: number, parent?: string): CommitOut => ({
      sha: String(n).repeat(40).slice(0, 40), short: String(n).repeat(7), subject: `Commit ${n}`, body_first_line: "", author: "A",
      date: "2026-12-01T00:00:00+00:00", parents: parent ? [parent] : [], is_merge: false, touches_folder: true, shallow: false,
    });
    const urls: string[] = [];
    let laterCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes("after=")) return later(++laterCalls);
      return new Response(JSON.stringify({ items: [mk(1, mk(2).sha)], total: 2, offset: 0, limit: 200, has_more: true, truncated: false, warnings: [] }));
    }));
    const page2 = () => new Response(JSON.stringify({ items: [mk(2)], total: 2, offset: 1, limit: 200, has_more: false, truncated: false, warnings: [] }));
    return { urls, page2, firstPages: () => urls.filter((u) => !u.includes("after=")).length };
  };

  test("a failed later page (422 stale cursor) keeps the list; Reload restarts from page 1 without the cursor", async () => {
    window.history.replaceState(null, "", "/");
    const stub = pageStub((n) => (n === 1
      ? new Response(JSON.stringify({ detail: "Unknown cursor commit." }), { status: 422 })
      : stub.page2()));
    renderTree();
    const list = await screen.findByRole("listbox", { name: "Commits" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load more commits: Unknown cursor commit.");
    expect(within(list).getAllByRole("option")).toHaveLength(1); // the loaded list stays
    expect(screen.queryByText(/Could not read the history/)).not.toBeInTheDocument();
    expect(within(alert).queryByRole("button", { name: "Retry" })).not.toBeInTheDocument(); // a 422 is not retried
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(stub.firstPages()).toBe(1);
    fireEvent.click(within(alert).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(stub.firstPages()).toBe(2)); // page 1 again, no `after`
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(stub.urls.filter((u) => u.includes("after="))).toHaveLength(1); // the stale cursor was dropped, not re-sent
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
  });

  test("a later page failing with a server error can be retried", async () => {
    window.history.replaceState(null, "", "/");
    const stub = pageStub((n) => (n <= 2 ? new Response(JSON.stringify({ detail: "Boom" }), { status: 500 }) : stub.page2()));
    renderTree();
    await screen.findByRole("listbox", { name: "Commits" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 }); // the hook retries a 5xx once
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    expect(stub.firstPages()).toBe(1);
  }, 10000);

  test("Load more fetches the next page; truncated history and warnings are shown", async () => {
    window.history.replaceState(null, "", "/");
    const mk = (n: number, parent?: string): CommitOut => ({
      sha: String(n).repeat(40).slice(0, 40), short: String(n).repeat(7), subject: `Commit ${n}`, body_first_line: "", author: "A",
      date: "2026-12-01T00:00:00+00:00", parents: parent ? [parent] : [], is_merge: false, touches_folder: true, shallow: false,
    });
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      const second = url.includes(`after=${mk(1).sha}`);
      const body = second
        ? { items: [mk(2)], total: 2, offset: 1, limit: 200, has_more: false, truncated: true, warnings: [{ code: "shallow", message: "Shallow clone" }] }
        : { items: [mk(1, mk(2).sha)], total: 2, offset: 0, limit: 200, has_more: true, truncated: false, warnings: [] };
      return new Response(JSON.stringify(body));
    }));
    renderTree();
    const list = await screen.findByRole("listbox", { name: "Commits" });
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(2));
    expect(urls.some((u) => u.includes(`after=${mk(1).sha}`))).toBe(true); // cursor paging
    expect(screen.getByText("The history is cut: older commits are not listed.")).toBeInTheDocument();
    expect(screen.getByText("Shallow clone")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });
});

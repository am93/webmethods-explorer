import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import CommitTree, { SELECTION_HELP } from "./index";
import { computeLanes, type LaneCommit } from "./lanes";
import { relativeDate, selectedShas, selectionSummary } from "./selection";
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
    expect(docs.className).toContain("opacity-50");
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

  test("Load more fetches the next page; truncated history and warnings are shown", async () => {
    window.history.replaceState(null, "", "/");
    const mk = (n: number, parent?: string): CommitOut => ({
      sha: String(n).repeat(40).slice(0, 40), short: String(n).repeat(7), subject: `Commit ${n}`, body_first_line: "", author: "A",
      date: "2026-12-01T00:00:00+00:00", parents: parent ? [parent] : [], is_merge: false, touches_folder: true, shallow: false,
    });
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      const second = url.includes("offset=1");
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
    expect(urls.some((u) => u.includes("offset=1"))).toBe(true);
    expect(screen.getByText("The history is cut: older commits are not listed.")).toBeInTheDocument();
    expect(screen.getByText("Shallow clone")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });
});

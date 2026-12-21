import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import ChangesView from "./index";
import { realGitApi } from "../../api/gitApi";
import { gitStore, orderRange, toChangesQuery, useCommitSelection } from "../../stores/gitStore";
import { selectionStore } from "../../stores/selectionStore";
import { MOCK_SHAS, mockGitApi } from "./mockGit";
import type { GitStatusOut } from "../../api/gitTypes";
import type { ScanOut } from "../../api/managementTypes";
import { useInvalidateOnFinish } from "../../hooks/useScans";
import { gitKeys } from "./useGit";
import { viewStore } from "../ReleaseCheck/viewStore";

const renderView = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChangesView />
    </QueryClientProvider>,
  );

beforeEach(() => {
  viewStore.reset();
  gitStore.reset();
  selectionStore.reset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("gitStore", () => {
  test("click selects one commit, shift-click a range from it, back on the anchor a single commit again", () => {
    gitStore.extendTo("i1", "b"); // no anchor yet
    expect(gitStore.getState().selection).toEqual({ kind: "commit", sha: "b" });
    gitStore.selectCommit("i1", "a");
    gitStore.extendTo("i1", "c");
    expect(gitStore.getState().selection).toEqual({ kind: "range", anchor: "a", head: "c" });
    gitStore.extendTo("i1", "d"); // keeps the anchor
    expect(gitStore.getState().selection).toEqual({ kind: "range", anchor: "a", head: "d" });
    gitStore.extendTo("i1", "a");
    expect(gitStore.getState().selection).toEqual({ kind: "commit", sha: "a" });
    gitStore.clearSelection("i1");
    expect(gitStore.getState().selection).toEqual({ kind: "none" });
  });

  test("selection and filters belong to one instance", () => {
    gitStore.selectCommit("i1", "a");
    gitStore.setFilters("i1", { q: "fix" });
    gitStore.extendTo("i2", "c"); // another instance starts fresh: no anchor from i1
    expect(gitStore.getState()).toEqual({ iid: "i2", selection: { kind: "commit", sha: "c" }, filters: { q: "", author: "" } });
  });

  test("useCommitSelection reads none for another instance", () => {
    gitStore.selectCommit("i1", "a");
    function Probe({ iid }: { iid: string }) {
      return <span>{useCommitSelection(iid).kind}</span>;
    }
    render(<><Probe iid="i1" /><Probe iid="i2" /></>);
    expect(screen.getByText("commit")).toBeInTheDocument();
    expect(screen.getByText("none")).toBeInTheDocument();
  });

  test("toChangesQuery and orderRange", () => {
    expect(toChangesQuery({ kind: "none" })).toBeNull();
    expect(toChangesQuery({ kind: "commit", sha: "a" })).toEqual({ to: "a" });
    expect(toChangesQuery({ kind: "range", anchor: "a", head: "b" })).toEqual({ from: "a", to: "b" });
    expect(toChangesQuery({ kind: "range", anchor: "a", head: "a" })).toEqual({ to: "a" });
    const list = ["n", "m", "o"]; // newest first
    expect(orderRange(list, { kind: "range", anchor: "n", head: "o" })).toEqual({ older: "o", newer: "n" });
    expect(orderRange(list, { kind: "range", anchor: "o", head: "n" })).toEqual({ older: "o", newer: "n" });
    expect(orderRange(list, { kind: "range", anchor: "x", head: "n" })).toEqual({ older: "x", newer: "n" });
  });
});

describe("cache", () => {
  test("a swapped range shares the changes cache entry; a single commit does not", () => {
    expect(gitKeys.changes("i", "b", "a")).toEqual(gitKeys.changes("i", "a", "b"));
    expect(gitKeys.changes("i", null, "a")).not.toEqual(gitKeys.changes("i", "a", "b"));
    expect(gitKeys.changes("i", "a", "a")).toEqual(gitKeys.changes("i", null, "a"));
  });

  test("a scan that finishes invalidates the git queries", () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const scan = (status: string) => ({ id: "s1", status }) as ScanOut;
    const { rerender } = renderHook(({ s }) => useInvalidateOnFinish(s), {
      initialProps: { s: scan("running") },
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });
    expect(spy).not.toHaveBeenCalled();
    rerender({ s: scan("succeeded") });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["git"] });
  });
});

describe("gitApi", () => {
  test("builds the documented URLs and leaves empty parameters out", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      return new Response("{}");
    }));
    await realGitApi.status("a/b");
    await realGitApi.commits("i1", { limit: 200, offset: 0, q: "", author: "jane doe" });
    await realGitApi.changes("i1", { to: "abc" });
    await realGitApi.changes("i1", { from: "abc", to: "def" });
    expect(urls).toEqual([
      "/api/instances/a%2Fb/git/status",
      "/api/instances/i1/git/commits?limit=200&offset=0&author=jane+doe",
      "/api/instances/i1/git/changes?to=abc",
      "/api/instances/i1/git/changes?from=abc&to=def",
    ]);
  });
});

describe("mockGit", () => {
  test("pages the history and keeps the merge's parents", async () => {
    const p1 = await mockGitApi.commits("i", { limit: 10 });
    expect(p1.items).toHaveLength(10);
    expect(p1.has_more).toBe(true);
    expect(p1.items[0]).toMatchObject({ sha: MOCK_SHAS.merge, is_merge: true, parents: [MOCK_SHAS.c5, MOCK_SHAS.s2] });
    expect(p1.items.find((c) => c.sha === MOCK_SHAS.docs)?.touches_folder).toBe(false);
    const p2 = await mockGitApi.commits("i", { limit: 10, offset: 10 });
    expect(p2.items[0].sha).not.toBe(p1.items[9].sha);
  });

  test("a range has both ends' changes, ghosts, a rename and edges between changed entities only", async () => {
    const r = await mockGitApi.changes("i", { from: MOCK_SHAS.c5, to: MOCK_SHAS.c3 }); // either order
    expect(r.range).toMatchObject({ kind: "range", from_sha: MOCK_SHAS.c3, to_sha: MOCK_SHAS.c5, base_sha: MOCK_SHAS.c2, linear: true });
    const ids = r.entities.map((x) => x.id);
    expect(ids).toContain("ent:OrderPkg/orders.api:legacySubmit"); // c3: deleted -> ghost
    expect(ids).toContain("ent:OrderPkg/orders.util:fmtDate"); // c4: renamed
    expect(ids).toContain("ent:DbAdapterPkg/db.services:insertOrder"); // c5
    expect(r.ghosts).toContain("ent:OrderPkg/orders.api:legacySubmit");
    expect(r.packages.find((p) => p.name === "CommonPkg")?.renamed_away).toEqual(["common.util:formatDate"]);
    expect(r.package_edges.map((e) => e.id)).toEqual(["pkg:OrderPkg->pkg:DbAdapterPkg"]);
    expect(r.outside.sample).toEqual(["README.md"]);
  });

  test("HEAD (the merge) shows the side line's net change against its first parent", async () => {
    const r = await mockGitApi.changes("i", { to: "HEAD" });
    expect(r.range).toMatchObject({ kind: "commit", to_sha: MOCK_SHAS.merge, base_sha: MOCK_SHAS.c5 });
    expect(r.entities.map((x) => [x.id, x.state, x.ghost])).toEqual([
      ["ent:CommonPkg/common.util:logEvent", "modified", false],
      ["ent:NotifyPkg/notify.mail:sendMail", "added", true],
    ]);
    expect(r.packages.find((p) => p.name === "NotifyPkg")).toMatchObject({ state: "added", package_level_change: true });
  });

  test("ends on parallel lines of the merge are not linear", async () => {
    const r = await mockGitApi.changes("i", { from: MOCK_SHAS.s1, to: MOCK_SHAS.c5 });
    expect(r.range.linear).toBe(false);
    expect(r.warnings.map((w) => w.code)).toContain("range_not_linear");
  });
});

describe("ChangesView", () => {
  test("?mockGit=1: commit history left, the selection's changes right", async () => {
    window.history.replaceState(null, "", "/?mockGit=1");
    renderView();
    const list = await screen.findByRole("list", { name: "Commits" });
    expect(screen.getByText(/Select a commit in the history/)).toBeInTheDocument();
    fireEvent.click(within(list).getByText(/Move formatDate to OrderPkg/));
    expect(await screen.findByRole("list", { name: "Changed packages" })).toHaveTextContent("OrderPkg");
    expect(screen.getByText("1 commit selected")).toBeInTheDocument();
    fireEvent.click(within(list).getByText(/Remove legacySubmit/), { shiftKey: true });
    expect(screen.getByText("A range of commits selected")).toBeInTheDocument();
    expect(await screen.findByText(/2 packages, 2 entities/)).toBeInTheDocument();
  });

  test("?mockGit=norepo and ?mockGit=noscan show empty states", async () => {
    window.history.replaceState(null, "", "/?mockGit=norepo");
    const v = renderView();
    expect(await screen.findByText("The scanned folder is not in a git repository")).toBeInTheDocument();
    v.unmount();
    window.history.replaceState(null, "", "/?mockGit=noscan");
    renderView();
    expect(await screen.findByText("This instance has not been scanned yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open scans" })).toBeInTheDocument();
  });

  test("status and history are refetched each time the view is shown again (HEAD can move)", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ is_repo: false, error: "not_a_repo", message: null, warnings: [] }));
    }));
    selectionStore.setInstance("i1");
    viewStore.set("changes");
    renderView();
    const statusCalls = () => urls.filter((u) => u.endsWith("/git/status")).length;
    await waitFor(() => expect(statusCalls()).toBe(1));
    act(() => viewStore.set("explorer"));
    act(() => viewStore.set("changes"));
    await waitFor(() => expect(statusCalls()).toBe(2));
  });

  test("an unknown instance (404) and a repository that went away (409 on the history)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Instance not found" }), { status: 404 })));
    selectionStore.setInstance("gone");
    const v = renderView();
    expect(await screen.findByText("The instance no longer exists.")).toBeInTheDocument();
    v.unmount();
    const ok = {
      is_repo: true, error: null, message: null, prefix: "", head: null, branch: "main", detached: false, shallow: false, partial: false,
      single_package: null, last_scan: { id: "s", kind: "full", status: "succeeded", ended_at: "2026-01-01T00:00:00Z" }, warnings: [],
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.includes("/status")
      ? new Response(JSON.stringify(ok))
      : new Response(JSON.stringify({ detail: "Not a git repository" }), { status: 409 }))));
    renderView();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the history: Not a git repository");
  });

  test("an instance not scanned from a folder, and a selection the backend rejects (422)", async () => {
    const status: Partial<GitStatusOut> = { is_repo: false, error: "not_folder_instance", message: "x", warnings: [] };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(status))));
    selectionStore.setInstance("i9");
    const v = renderView();
    expect(await screen.findByText("Changes need an instance scanned from a folder")).toBeInTheDocument();
    v.unmount();

    const ok: GitStatusOut = {
      is_repo: true, error: null, message: null, prefix: "", head: "a".repeat(40), branch: "main", detached: false, shallow: false,
      partial: false, single_package: null, last_scan: { id: "s", kind: "full", status: "succeeded", ended_at: "2026-01-01T00:00:00Z" }, warnings: [],
    };
    const commit = { sha: "a".repeat(40), short: "aaaaaaa", subject: "First", body_first_line: "", author: "J", date: "", parents: [], is_merge: false, touches_folder: true, shallow: false };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/status")) return new Response(JSON.stringify(ok));
      if (url.includes("/commits")) return new Response(JSON.stringify({ items: [commit], total: 1, offset: 0, limit: 200, has_more: false, truncated: false, warnings: [] }));
      return new Response(JSON.stringify({ detail: "Unknown revision" }), { status: 422 });
    }));
    renderView();
    fireEvent.click(await screen.findByText("First"));
    expect(await screen.findByRole("alert")).toHaveTextContent("This selection cannot be compared: Unknown revision");
  });
});

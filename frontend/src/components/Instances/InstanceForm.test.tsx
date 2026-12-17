import { fireEvent, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import InstanceForm from "./InstanceForm";
import { draftFromInstance, emptyDraft, toPayload, validateDraft } from "./validation";
import { errResponse, instance, renderWithClient, stubFetch } from "./testUtils";

afterEach(() => vi.unstubAllGlobals());

describe("validateDraft", () => {
  const ok = { ...emptyDraft(), name: "x", host: "h", password: "p" };
  test("accepts a valid draft", () => expect(validateDraft(ok, { editing: false })).toEqual({}));
  test("port bounds", () => {
    expect(validateDraft({ ...ok, port: "0" }, { editing: false }).port).toBeTruthy();
    expect(validateDraft({ ...ok, port: "65536" }, { editing: false }).port).toBeTruthy();
    expect(validateDraft({ ...ok, port: "abc" }, { editing: false }).port).toBeTruthy();
    expect(validateDraft({ ...ok, port: "65535" }, { editing: false }).port).toBeUndefined();
  });
  test("required fields and host shape", () => {
    const e = validateDraft({ ...emptyDraft(), host: "http://a/b" }, { editing: false });
    expect(e.name).toBeTruthy();
    expect(e.host).toBeTruthy();
    expect(e.password).toBeTruthy();
  });
  test("password optional on edit; env var satisfies create", () => {
    expect(validateDraft({ ...ok, password: "" }, { editing: true }).password).toBeUndefined();
    expect(validateDraft({ ...ok, password: "", credentialEnv: "MY_PW" }, { editing: false }).password).toBeUndefined();
  });
  test("fixture needs a directory and yields scan_config", () => {
    const d = { ...emptyDraft(), name: "demo", source: "fixture" as const };
    expect(validateDraft(d, { editing: false }).fixtureDir).toBeTruthy();
    expect(toPayload({ ...d, fixtureDir: "/fx" }).scan_config).toEqual({ source: "fixture", fixture_dir: "/fx" });
  });
  test("edit payload omits empty password", () => {
    const body = toPayload(draftFromInstance(instance));
    expect("password" in body).toBe(false);
  });
});

function fill(label: RegExp | string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

test("shows validation errors and does not call the API", () => {
  const calls = stubFetch(() => ({}));
  renderWithClient(<InstanceForm onDone={() => {}} onCancel={() => {}} />);
  fill("Port", "70000");
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  expect(screen.getByText("Name is required")).toBeInTheDocument();
  expect(screen.getByText(/Port must be between 1 and 65535/)).toBeInTheDocument();
  expect(calls).toHaveLength(0);
});

test("password is sent once, then cleared and never rendered", async () => {
  const calls = stubFetch(() => errResponse(500, "boom"));
  renderWithClient(<InstanceForm onDone={() => {}} onCancel={() => {}} />);
  fill("Name", "DEV");
  fill("Host", "is.example.com");
  fill("Password", "s3cret!");
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  await screen.findByText(/boom/);
  expect(calls[0].body.password).toBe("s3cret!");
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  expect(document.body.innerHTML).not.toContain("s3cret!");
});

test("edit shows keyring note, empty password input, and omits password when unchanged", async () => {
  const calls = stubFetch(() => instance);
  const done = vi.fn();
  renderWithClient(<InstanceForm instance={instance} onDone={done} onCancel={() => {}} />);
  expect(screen.getByText(/Stored in OS keyring/)).toBeInTheDocument();
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(calls[0].method).toBe("PUT");
  expect("password" in calls[0].body).toBe(false);
});

test("503 no-keyring reveals the credential_env fallback", async () => {
  const calls = stubFetch((r) => (r.body.credential_env ? instance : errResponse(503, "no keyring")));
  const done = vi.fn();
  renderWithClient(<InstanceForm onDone={done} onCancel={() => {}} />);
  fill("Name", "DEV");
  fill("Host", "h");
  fill("Password", "pw");
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  await screen.findByText(/OS keyring is not available/);
  fill(/Credential environment variable/, "WM_PW");
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(calls[1].body.credential_env).toBe("WM_PW");
  expect("password" in calls[1].body).toBe(false);
});

test("warns when TLS verification is disabled", () => {
  stubFetch(() => ({}));
  renderWithClient(<InstanceForm onDone={() => {}} onCancel={() => {}} />);
  fireEvent.click(screen.getByLabelText("Verify TLS certificate"));
  expect(screen.getByRole("alert")).toHaveTextContent(/verification is disabled/);
});

test("test connection renders steps and categorized error with hint", async () => {
  stubFetch((r) =>
    r.path.endsWith("/test")
      ? { ok: false, steps: [{ name: "Connect", ok: true, detail: "5 ms" }, { name: "Authenticate", ok: false, detail: "401" }], error_category: "auth" }
      : {},
  );
  renderWithClient(<InstanceForm instance={instance} onDone={() => {}} onCancel={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Test connection/ }));
  const res = await screen.findByRole("status", { name: "Connection test result" });
  expect(res).toHaveTextContent("Connection failed");
  expect(res).toHaveTextContent("Authenticate");
  expect(res).toHaveTextContent("Authentication failed");
  expect(res).toHaveTextContent(/username and password/);
});

test("test connection success shows server version", async () => {
  stubFetch(() => ({ ok: true, steps: [{ name: "Connect", ok: true, detail: "" }], server_version: "11.1" }));
  renderWithClient(<InstanceForm instance={instance} onDone={() => {}} onCancel={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Test connection/ }));
  expect(await screen.findByText("Connection OK")).toBeInTheDocument();
  expect(screen.getByText(/Server 11.1/)).toBeInTheDocument();
});

test("package include/exclude patterns round-trip into scan_config and never leak when empty", () => {
  const d = { ...draftFromInstance(instance), packagesInclude: "Acme*, Billing*", packagesExclude: " Wm* " };
  expect(toPayload(d).scan_config).toMatchObject({ packages_include: ["Acme*", "Billing*"], packages_exclude: ["Wm*"] });
  const back = draftFromInstance({ ...instance, scan_config: toPayload(d).scan_config });
  expect(back.packagesInclude).toBe("Acme*, Billing*");
  const cleared = toPayload({ ...back, packagesInclude: "", packagesExclude: "" }).scan_config;
  expect(cleared).not.toHaveProperty("packages_include");
  expect(cleared).not.toHaveProperty("packages_exclude");
});

test("Save diagnostics shows the probe JSON with a review warning", async () => {
  stubFetch((r) => {
    if (r.path.endsWith("/diagnostics")) return { probes: [{ probe: "list_packages", status: 200 }] };
    return {};
  });
  renderWithClient(<InstanceForm instance={instance} onDone={() => {}} onCancel={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Save diagnostics/ }));
  const box = await screen.findByLabelText("Diagnostics JSON");
  expect((box as HTMLTextAreaElement).value).toContain('"probe": "list_packages"');
  expect(screen.getByText(/Review before sharing/)).toBeInTheDocument();
});

import { fireEvent, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import InstanceForm from "./InstanceForm";
import { errResponse, instance, renderWithClient, stubFetch } from "./testUtils";

afterEach(() => vi.unstubAllGlobals());

function fill(label: RegExp | string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

test("has no server connection fields (local folder only)", () => {
  stubFetch(() => ({}));
  renderWithClient(<InstanceForm onDone={() => {}} onCancel={() => {}} />);
  for (const l of ["Host", "Port", "Password", "Username"]) expect(screen.queryByLabelText(l)).toBeNull();
  expect(screen.getByLabelText("Packages folder")).toBeInTheDocument();
});

test("shows validation errors and does not call the API", () => {
  const calls = stubFetch(() => ({}));
  renderWithClient(<InstanceForm onDone={() => {}} onCancel={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  expect(screen.getByText("Name is required")).toBeInTheDocument();
  expect(screen.getByText("Folder path is required")).toBeInTheDocument();
  expect(calls).toHaveLength(0);
});

test("creates the instance with a folder scan_config", async () => {
  const calls = stubFetch(() => instance);
  const done = vi.fn();
  renderWithClient(<InstanceForm onDone={done} onCancel={() => {}} />);
  fill("Name", "DEV");
  fill("Packages folder", "/data/Packages");
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(calls[0].method).toBe("POST");
  expect(calls[0].body).toEqual({ name: "DEV", scan_config: { source: "folder", folder_path: "/data/Packages" } });
});

test("shows the server's message when the folder is rejected", async () => {
  stubFetch(() => errResponse(422, "Folder not found or not a directory"));
  renderWithClient(<InstanceForm onDone={() => {}} onCancel={() => {}} />);
  fill("Name", "DEV");
  fill("Packages folder", "/nope");
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  expect(await screen.findByText(/Folder not found or not a directory/)).toBeInTheDocument();
});

test("edit saves with PUT", async () => {
  const calls = stubFetch(() => instance);
  const done = vi.fn();
  renderWithClient(<InstanceForm instance={instance} onDone={done} onCancel={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(calls[0].method).toBe("PUT");
});

test("Test folder renders the steps", async () => {
  stubFetch((r) => (r.path.endsWith("/test") ? { ok: false, steps: [{ name: "folder", ok: false, detail: "does not exist" }] } : {}));
  renderWithClient(<InstanceForm instance={instance} onDone={() => {}} onCancel={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Test folder/ }));
  const res = await screen.findByRole("status", { name: "Folder test result" });
  expect(res).toHaveTextContent("Folder cannot be read");
  expect(res).toHaveTextContent("does not exist");
});

test("Save diagnostics shows the structure-only JSON", async () => {
  stubFetch((r) => (r.path.endsWith("/diagnostics") ? { kind: "folder_survey", survey: { counts: { packages: 2 } } } : {}));
  renderWithClient(<InstanceForm instance={instance} onDone={() => {}} onCancel={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Save diagnostics/ }));
  const box = await screen.findByLabelText("Diagnostics JSON");
  expect((box as HTMLTextAreaElement).value).toContain('"folder_survey"');
  expect(screen.getByText(/no file names, asset names or file contents/)).toBeInTheDocument();
});

test("Parallel packages defaults to 4 (not sent), is validated 1-16 and is saved when changed", async () => {
  const calls = stubFetch(() => instance);
  const done = vi.fn();
  renderWithClient(<InstanceForm onDone={done} onCancel={() => {}} />);
  const field = screen.getByLabelText("Parallel packages") as HTMLInputElement;
  expect(field.value).toBe("4");
  expect(screen.getByText(/antivirus makes scanning unstable/)).toBeInTheDocument();
  fill("Name", "DEV");
  fill("Packages folder", "/data/Packages");
  for (const bad of ["0", "17", "2.5", "abc", ""]) {
    fill("Parallel packages", bad);
    fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
    expect(screen.getByText("Enter a whole number from 1 to 16")).toBeInTheDocument();
  }
  expect(calls).toHaveLength(0);
  fill("Parallel packages", "8");
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(calls[0].body).toEqual({ name: "DEV", scan_config: { source: "folder", folder_path: "/data/Packages", concurrency: 8 } });
});

test("an old instance without a stored value shows 4; a stored 1 is kept", () => {
  stubFetch(() => ({}));
  const { unmount } = renderWithClient(<InstanceForm instance={instance} onDone={() => {}} onCancel={() => {}} />);
  expect((screen.getByLabelText("Parallel packages") as HTMLInputElement).value).toBe("4");
  unmount();
  renderWithClient(
    <InstanceForm instance={{ ...instance, scan_config: { ...instance.scan_config, concurrency: 1 } }} onDone={() => {}} onCancel={() => {}} />,
  );
  expect((screen.getByLabelText("Parallel packages") as HTMLInputElement).value).toBe("1");
});

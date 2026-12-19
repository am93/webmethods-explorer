import { describe, expect, it } from "vitest";
import { draftFromInstance, emptyDraft, toPayload, validateDraft } from "./validation";

describe("local folder instances", () => {
  it("requires a name and a folder path", () => {
    expect(validateDraft(emptyDraft())).toEqual({ name: "Name is required", folderPath: "Folder path is required" });
    expect(validateDraft({ ...emptyDraft(), name: "Repo", folderPath: "D:\\Dev\\Packages" })).toEqual({});
  });

  it("sends only the name and scan_config, with trimmed path and include/exclude patterns", () => {
    const body = toPayload({
      ...emptyDraft(), name: " Repo ", folderPath: " D:\\Dev\\Packages ", packagesExclude: "Wm*, Default",
    });
    expect(body).toEqual({
      name: "Repo",
      scan_config: { source: "folder", folder_path: "D:\\Dev\\Packages", packages_exclude: ["Wm*", "Default"] },
    });
  });

  it("round-trips an existing instance into the form and keeps unknown scan_config keys", () => {
    const cfg = { source: "folder", folder_path: "/x/Packages", packages_include: ["A*"], concurrency: 2 };
    const d = draftFromInstance({ id: "1", name: "Repo", created_at: "", updated_at: "", scan_config: cfg });
    expect(d.folderPath).toBe("/x/Packages");
    expect(d.packagesInclude).toBe("A*");
    const body = toPayload({ ...d, packagesInclude: "" });
    expect(body.scan_config).toEqual({ source: "folder", folder_path: "/x/Packages", concurrency: 2 });
  });
});

describe("code analysis option", () => {
  it("is stored as scan_config.analyze_code and omitted when off", () => {
    const base = { ...emptyDraft(), name: "R", folderPath: "/x" };
    expect(toPayload({ ...base, analyzeCode: true }).scan_config.analyze_code).toBe(true);
    expect(toPayload(base).scan_config).not.toHaveProperty("analyze_code");
    const d = draftFromInstance({ id: "1", name: "R", created_at: "", updated_at: "", scan_config: { source: "folder", folder_path: "/x", analyze_code: true } });
    expect(d.analyzeCode).toBe(true);
  });
});

describe("parallel packages option", () => {
  const base = { ...emptyDraft(), name: "R", folderPath: "/x" };
  it("is omitted at the default (4), stored otherwise, and validated 1-16", () => {
    expect(toPayload(base).scan_config).not.toHaveProperty("concurrency");
    expect(toPayload({ ...base, concurrency: "1" }).scan_config.concurrency).toBe(1);
    expect(toPayload({ ...base, concurrency: "16" }).scan_config.concurrency).toBe(16);
    expect(toPayload({ ...base, concurrency: "4" }, ).scan_config).not.toHaveProperty("concurrency");
    for (const bad of ["0", "17", "-1", "2.5", "x", "", " "]) expect(validateDraft({ ...base, concurrency: bad })).toHaveProperty("concurrency");
    for (const ok of ["1", "4", " 16 "]) expect(validateDraft({ ...base, concurrency: ok })).toEqual({});
  });
  it("shows invalid stored values as the default", () => {
    const d = (c: unknown) => draftFromInstance({ id: "1", name: "R", created_at: "", updated_at: "", scan_config: { source: "folder", folder_path: "/x", concurrency: c } });
    expect(d(8).concurrency).toBe("8");
    for (const junk of [0, 99, "abc", true, null, 2.5]) expect(d(junk).concurrency).toBe("4");
  });
});

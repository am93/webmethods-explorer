import { describe, expect, it } from "vitest";
import { draftFromInstance, emptyDraft, toPayload, validateDraft } from "./validation";

describe("local folder instances", () => {
  it("requires a folder path and nothing about host or credentials", () => {
    const d = { ...emptyDraft(), name: "Repo", source: "folder" as const };
    expect(validateDraft(d, { editing: false })).toEqual({ folderPath: "Folder path is required" });
    expect(validateDraft({ ...d, folderPath: "D:\\Dev\\Packages" }, { editing: false })).toEqual({});
  });

  it("sends the folder in scan_config with placeholder connection fields and keeps include/exclude", () => {
    const body = toPayload({
      ...emptyDraft(), name: "Repo", source: "folder", folderPath: " D:\\Dev\\Packages ", packagesExclude: "Wm*, Default",
    });
    expect(body.scan_config).toEqual({ source: "folder", folder_path: "D:\\Dev\\Packages", packages_exclude: ["Wm*", "Default"] });
    expect(body.host).toBe("local-folder");
    expect(body).not.toHaveProperty("password");
  });

  it("round-trips an existing folder instance into the form", () => {
    const d = draftFromInstance({
      id: "1", name: "Repo", host: "local-folder", port: 1, protocol: "http", username: "-", has_credentials: false,
      verify_tls: true, ca_bundle_path: null, timeout_s: 30, created_at: "", updated_at: "",
      scan_config: { source: "folder", folder_path: "/x/Packages", packages_include: ["A*"] },
    });
    expect(d.source).toBe("folder");
    expect(d.folderPath).toBe("/x/Packages");
    expect(d.packagesInclude).toBe("A*");
  });
});

import { describe, expect, it, vi } from "vitest";

import { buildPathCopyMenuItems } from "./BrowseExplorer";

describe("buildPathCopyMenuItems", () => {
  it("builds relative and absolute copy actions with the repository separator", () => {
    const copy = vi.fn();
    const items = buildPathCopyMenuItems("src/ui/browse", "E:\\workspace\\sample-repo", copy);

    expect(items.map((item) => item.label)).toEqual(["パスをコピー", "フルパスをコピー"]);
    expect(items.map((item) => item.description)).toEqual([
      "src/ui/browse",
      "E:\\workspace\\sample-repo\\src\\ui\\browse",
    ]);

    items[0].onClick?.();
    items[1].onClick?.();
    expect(copy).toHaveBeenNthCalledWith(1, "src/ui/browse");
    expect(copy).toHaveBeenNthCalledWith(2, "E:\\workspace\\sample-repo\\src\\ui\\browse");
  });

  it("returns no actions without a repository root", () => {
    expect(buildPathCopyMenuItems("README.md", null)).toEqual([]);
  });

  it("keeps POSIX absolute paths with forward slashes", () => {
    const copy = vi.fn();
    const items = buildPathCopyMenuItems("src/app.ts", "/work/repo", copy);
    items[1].onClick?.();
    expect(copy).toHaveBeenCalledWith("/work/repo/src/app.ts");
  });
});

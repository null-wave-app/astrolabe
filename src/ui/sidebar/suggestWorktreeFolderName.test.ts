import { describe, expect, it } from "vitest";

import { joinPath } from "../../lib/path";
import { suggestWorktreeFolderName } from "./RefSidebar";

describe("suggestWorktreeFolderName", () => {
  it("combines the repo folder name and the branch name", () => {
    expect(suggestWorktreeFolderName("C:\\repos\\myrepo", "feature")).toBe("myrepo-feature");
  });

  it("uses only the last path segment of a slashed branch name", () => {
    expect(suggestWorktreeFolderName("C:\\repos\\myrepo", "feature/foo")).toBe("myrepo-foo");
  });

  it("works with posix-style repo paths", () => {
    expect(suggestWorktreeFolderName("/fixture-home/user/myrepo", "release/1.0")).toBe("myrepo-1.0");
  });

  it("falls back to 'repo' when repoPath is null/undefined/empty", () => {
    expect(suggestWorktreeFolderName(null, "main")).toBe("repo-main");
    expect(suggestWorktreeFolderName(undefined, "main")).toBe("repo-main");
    expect(suggestWorktreeFolderName("", "main")).toBe("repo-main");
  });
});

// WorktreeCreateModal のフルパスプレビューは joinPath(parentDir, folderName) で組み立てる。
// 既定フォルダ名（suggestWorktreeFolderName）と合わせた合成結果が、選んだ親フォルダの
// 区切り文字に追従することを確認する（Windows の `\` / POSIX の `/`）。
describe("worktree full-path preview (joinPath + suggestWorktreeFolderName)", () => {
  it("joins a windows parent dir with the suggested folder name using backslash", () => {
    const name = suggestWorktreeFolderName("C:\\repos\\myrepo", "feature/foo");
    expect(joinPath("D:\\worktrees", name)).toBe("D:\\worktrees\\myrepo-foo");
  });

  it("joins a posix parent dir with the suggested folder name using slash", () => {
    const name = suggestWorktreeFolderName("/fixture-home/user/myrepo", "release/1.0");
    expect(joinPath("/tmp/wt", name)).toBe("/tmp/wt/myrepo-1.0");
  });

  it("trims trailing separators on the parent dir before joining", () => {
    const name = suggestWorktreeFolderName("C:\\repos\\myrepo", "main");
    expect(joinPath("D:\\worktrees\\", name)).toBe("D:\\worktrees\\myrepo-main");
  });
});

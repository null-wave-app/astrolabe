import { describe, expect, it } from "vitest";

import { basename, joinPath, pathKey, repoNameFromUrl, samePath } from "./path";

describe("pathKey / samePath", () => {
  it("区切り文字の違いを吸収する（worktree 一覧は / 区切り、タブは \\ 区切りで来る）", () => {
    expect(
      samePath("E:\\example\\workspace\\sample-repo", "E:/example/workspace/sample-repo"),
    ).toBe(true);
  });

  it("末尾スラッシュの有無を吸収する", () => {
    expect(samePath("E:/repo/", "E:/repo")).toBe(true);
    expect(samePath("E:\\repo\\", "E:/repo")).toBe(true);
  });

  it("大小を区別しない（Windows 前提）", () => {
    expect(samePath("E:/Example/Repo", "e:/example/repo")).toBe(true);
  });

  it("別の場所は false", () => {
    expect(samePath("E:/repo/a", "E:/repo/b")).toBe(false);
    // 前方一致でしかない別ディレクトリを同一視しない。
    expect(samePath("E:/repo", "E:/repo2")).toBe(false);
  });

  it("null/undefined/空文字は常に false（誤って同一視しない）", () => {
    expect(samePath(null, null)).toBe(false);
    expect(samePath(undefined, "E:/repo")).toBe(false);
    expect(samePath("", "")).toBe(false);
    expect(samePath("E:/repo", null)).toBe(false);
  });

  it("pathKey は非文字列でも throw しない", () => {
    expect(pathKey(null)).toBe("");
    expect(pathKey(undefined)).toBe("");
  });
});

// 既存ヘルパの回帰（path.ts に手を入れたので併せて固定する）。
describe("basename / joinPath / repoNameFromUrl", () => {
  it("basename は両方の区切りに対応し、壊れた入力でも空文字を返す", () => {
    expect(basename("E:\\a\\b\\c.txt")).toBe("c.txt");
    expect(basename("E:/a/b/")).toBe("b");
    expect(basename(null)).toBe("");
  });

  it("joinPath は親の区切り文字に合わせる", () => {
    expect(joinPath("E:\\a", "b")).toBe("E:\\a\\b");
    expect(joinPath("E:/a", "b")).toBe("E:/a/b");
    expect(joinPath("E:/a/", "/b")).toBe("E:/a/b");
  });

  it("repoNameFromUrl は末尾 .git を落とす", () => {
    expect(repoNameFromUrl("git@example.com:group/repo.git")).toBe("repo");
    expect(repoNameFromUrl("https://example.com/group/repo/")).toBe("repo");
  });
});

describe("path case sensitivity", () => {
  it("can preserve case for case-sensitive volumes", () => {
    expect(pathKey("/fixture-users/me/Repo", false)).not.toBe(
      pathKey("/fixture-users/me/repo", false),
    );
  });

  it("can normalize case for Windows volumes", () => {
    expect(pathKey("E:/Example/Repo", true)).toBe(
      pathKey("e:/example/repo", true),
    );
  });
});

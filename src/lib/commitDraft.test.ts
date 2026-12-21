import { beforeEach, describe, expect, it, vi } from "vitest";

import { getCommitDraft, setCommitDraft } from "./commitDraft";

describe("commitDraft", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
  });

  it("keeps drafts isolated by repository", () => {
    setCommitDraft("C:/repo-a", "fix: A");
    setCommitDraft("C:/repo-b", "fix: B");
    expect(getCommitDraft("C:/repo-a")).toBe("fix: A");
    expect(getCommitDraft("C:/repo-b")).toBe("fix: B");
  });

  it("removes an empty draft", () => {
    setCommitDraft("C:/repo-a", "wip");
    setCommitDraft("C:/repo-a", "");
    expect(getCommitDraft("C:/repo-a")).toBe("");
  });
});

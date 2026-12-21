import { describe, expect, it, vi } from "vitest";

vi.mock("./i18n", () => ({
  tr: (key: string, ...args: unknown[]) =>
    `${key}${args.length ? `(${args.join(",")})` : ""}`,
}));

import { localizeGitError } from "./localizeGitError";

describe("localizeGitError", () => {
  it("localizes a stable kind and its known actions", () => {
    const result = localizeGitError({
      kind: "indexLockExists",
      message: "別の Git プロセスが動作中か、前回の操作が異常終了して、ロックファイル (.git/index.lock) が残っています。他に Git を使っている操作がないことを確認してから、ロックを削除して再試行してください。",
      raw: "fatal: Unable to create '.git/index.lock': File exists.",
      actions: [{ id: "removeIndexLock", label: "ロックを削除して再試行", danger: true }],
    });
    expect(result.message).toBe("gitError.indexLockExists");
    expect(result.actions?.[0].label).toBe("gitError.action.removeIndexLock");
    expect(result.raw).toBe("fatal: Unable to create '.git/index.lock': File exists.");
  });

  it("passes dynamic host values to the catalog", () => {
    const result = localizeGitError({
      kind: "hostKeyUnknown",
      message: "リモートホスト 'git.example.com' の鍵を確認できませんでした。",
      actions: [{ id: "addKnownHost:git.example.com", label: "known_hosts に追加して再試行" }],
    });
    expect(result.message).toBe("gitError.hostKeyUnknown(git.example.com)");
    expect(result.actions?.[0].label).toBe("gitError.action.addKnownHost");
  });

  it("keeps unknown messages and unknown actions unchanged", () => {
    const message = "A user-provided path /tmp/例 or raw fragment";
    const result = localizeGitError({
      kind: "unknown",
      message,
      raw: "raw stderr",
      actions: [{ id: "futureAction", label: "保持するラベル" }],
    });
    expect(result.message).toBe(message);
    expect(result.actions?.[0].label).toBe("保持するラベル");
    expect(result.raw).toBe("raw stderr");
  });
});

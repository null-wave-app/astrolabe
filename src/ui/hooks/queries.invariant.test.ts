import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { isRepoScopedKey } from "./queries";

/**
 * 「リポジトリに紐づくクエリのキーは必ず repoPath を含める」という不変条件を、
 * 実ソースを走査して検査するガードテスト。
 *
 * なぜテストで縛るのか: リポジトリタブを切り替えても Stashes や閲覧ツリーが
 * 更新されない不具合は、invalidate 対象キーを**手で列挙**していたために新しい
 * クエリが漏れたのが原因だった。invalidate 側は述語（isRepoScopedKey）に変えて
 * 自動化したが、その述語が効くのは「キーに repoPath が入っている」前提が
 * 守られている場合だけ。前提が破られたら気付けるように、ここで機械的に検査する。
 *
 * 基底クラスや interface では縛れない（React Query はキー駆動で、クエリごとに
 * クラスを持たない）ため、規約の置き場所はキーの形そのものになる。
 */

const SRC_DIR = join(process.cwd(), "src");

/** `queryKey: [...]` の中身（1行に収まっている前提。複数行のものは別途拾う）。 */
const QUERY_KEY_RE = /queryKey:\s*\[([^\]]*)\]/g;

/**
 * リポジトリに紐づかない（＝repoPath を含まなくて良い）クエリキーの先頭要素。
 * ここに足すときは「本当にリポジトリ非依存か」を確認すること。
 */
const REPO_INDEPENDENT_KEYS = new Set([
  // 「今どのリポジトリを開いているか」自体。どのリポジトリにも属さない。
  '"currentRepo"',
  // Absolute filesystem path classification does not consult the active Git repository.
  '"workspacePath"',
  // SSH 設定はユーザー単位（~/.ssh）でリポジトリに依存しない。
  '"sshKeys"',
  '"sshConfig"',
  '"knownHostsList"',
  // 操作ログはアプリ全体で1本（リポジトリ横断の時系列）なのでリポジトリに紐づかない。
  '"commandLogTail"',
  '"commandLogPath"',
]);

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

interface Violation {
  file: string;
  key: string;
}

function findViolations(): Violation[] {
  const violations: Violation[] = [];
  for (const file of collectSourceFiles(SRC_DIR)) {
    // 行単位で見る。`invalidateQueries` の行は対象外にする: invalidate は
    // 前方一致で効くので `["diff"]` のように**意図的に**広いプレフィックスを
    // 渡すことがあり、これは不変条件の対象（クエリの宣言）ではない。
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.includes("invalidateQueries")) continue;
      for (const match of line.matchAll(QUERY_KEY_RE)) {
        const inner = match[1].trim();
        if (inner === "") continue;
        const parts = inner.split(",").map((p) => p.trim()).filter(Boolean);
        const head = parts[0] ?? "";
        // queryKeys.* / refQueryKeys.* のヘルパ経由は、ヘルパ側で repoPath を含めている。
        if (head.includes("queryKeys.")) continue;
        if (REPO_INDEPENDENT_KEYS.has(head)) continue;
        // それ以外は repoPath を要素に含めていなければ違反。
        if (!parts.some((p) => p === "repoPath")) {
          violations.push({ file: file.replace(SRC_DIR, "src"), key: `[${inner}]` });
        }
      }
    }
  }
  return violations;
}

describe("リポジトリに紐づくクエリキーの不変条件", () => {
  it("repoPath を含まないリポジトリ依存クエリキーが存在しない", () => {
    const violations = findViolations();
    const report = violations.map((v) => `  ${v.file}: ${v.key}`).join("\n");
    expect(
      violations,
      `リポジトリに紐づくクエリキーには repoPath を含めてください。\n` +
        `含めないと (1) 別リポジトリの同名パスがキャッシュを共有し、\n` +
        `(2) リポジトリ切替時の一括 invalidate（isRepoScopedKey 述語）から漏れます。\n` +
        `リポジトリ非依存なキーなら REPO_INDEPENDENT_KEYS に追加してください。\n` +
        `違反:\n${report}`,
    ).toEqual([]);
  });

  it("走査が機能している（キーを1つも拾えていない、という取りこぼしを防ぐ）", () => {
    // 実装が壊れて 0 件マッチになると、上のテストが常に通ってしまうので下限を置く。
    let count = 0;
    for (const file of collectSourceFiles(SRC_DIR)) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (line.includes("invalidateQueries")) continue;
        count += [...line.matchAll(QUERY_KEY_RE)].length;
      }
    }
    expect(count).toBeGreaterThan(20);
  });
});

describe("isRepoScopedKey", () => {
  const repo = "E:\\example\\workspace\\sample-repo";

  it("キーに repoPath を含むものだけ true", () => {
    expect(isRepoScopedKey(["status", repo], repo)).toBe(true);
    expect(isRepoScopedKey(["spreadsheetPart", repo, "a.xlsx", null, "image1.png"], repo)).toBe(true);
    expect(isRepoScopedKey(["sshKeys"], repo)).toBe(false);
    expect(isRepoScopedKey(["status", "E:\\other\\repo"], repo)).toBe(false);
  });

  it("repoPath が null のときは何も対象にしない", () => {
    expect(isRepoScopedKey(["status", null], null)).toBe(false);
    expect(isRepoScopedKey(["status", repo], null)).toBe(false);
  });

  it("入れ子のオブジェクトに紛れた repoPath は拾わない（要素そのものが一致する場合のみ）", () => {
    // ContentRef 等のオブジェクト内部までは見ない。トップレベル要素での一致が規約。
    expect(isRepoScopedKey(["diff", { repo }], repo)).toBe(false);
  });
});

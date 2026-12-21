import { describe, expect, it } from "vitest";

import {
  canGoBack,
  canGoForward,
  currentEntry,
  EMPTY_BROWSE_HISTORY,
  navigateHistory,
  pushHistory,
  recordCursor,
  type BrowseHistoryState,
} from "./browseHistory";

/** パス列から履歴を組み立てる補助。 */
function build(...paths: string[]): BrowseHistoryState {
  return paths.reduce((s, p) => pushHistory(s, p), EMPTY_BROWSE_HISTORY);
}

describe("pushHistory", () => {
  it("開いた順に積み、現在位置は末尾", () => {
    const s = build("a", "b", "c");
    expect(s.entries.map((e) => e.path)).toEqual(["a", "b", "c"]);
    expect(s.index).toBe(2);
  });

  it("同じファイルを連続で開いても積まない（戻るのに何度も押さずに済む）", () => {
    const s = pushHistory(build("a"), "a");
    expect(s.entries).toHaveLength(1);
  });

  it("戻ってから別を開くと進む側は捨てる（ブラウザと同じ）", () => {
    let s = build("a", "b", "c");
    s = navigateHistory(s, -1); // b
    s = pushHistory(s, "x");
    expect(s.entries.map((e) => e.path)).toEqual(["a", "b", "x"]);
    expect(s.index).toBe(2);
    expect(canGoForward(s)).toBe(false);
  });

  it("上限を超えたら古いものから捨て、現在位置もずれない", () => {
    let s = EMPTY_BROWSE_HISTORY;
    for (let i = 0; i < 150; i++) s = pushHistory(s, `f${i}`);
    expect(s.entries).toHaveLength(100);
    // 末尾は最後に開いたもの、現在位置は末尾。
    expect(s.entries[s.entries.length - 1].path).toBe("f149");
    expect(s.index).toBe(99);
    expect(currentEntry(s)?.path).toBe("f149");
  });
});

describe("navigateHistory", () => {
  it("戻る/進むで現在位置が動く", () => {
    let s = build("a", "b", "c");
    s = navigateHistory(s, -1);
    expect(currentEntry(s)?.path).toBe("b");
    s = navigateHistory(s, -1);
    expect(currentEntry(s)?.path).toBe("a");
    s = navigateHistory(s, 1);
    expect(currentEntry(s)?.path).toBe("b");
  });

  it("端では動かない（これ以上戻れない/進めない）", () => {
    const s = build("a");
    expect(navigateHistory(s, -1)).toBe(s);
    expect(navigateHistory(s, 1)).toBe(s);
  });

  it("空の履歴では何もしない", () => {
    expect(navigateHistory(EMPTY_BROWSE_HISTORY, -1)).toBe(EMPTY_BROWSE_HISTORY);
  });

  it("canGoBack / canGoForward が端を正しく表す", () => {
    const s = build("a", "b");
    expect(canGoBack(s)).toBe(true);
    expect(canGoForward(s)).toBe(false);
    const back = navigateHistory(s, -1);
    expect(canGoBack(back)).toBe(false);
    expect(canGoForward(back)).toBe(true);
    expect(canGoBack(EMPTY_BROWSE_HISTORY)).toBe(false);
    expect(canGoForward(EMPTY_BROWSE_HISTORY)).toBe(false);
  });
});

describe("recordCursor", () => {
  it("現在位置のカーソル行を覚え、戻ったときに復元できる", () => {
    let s = build("a", "b");
    s = recordCursor(s, "b", 42);
    s = navigateHistory(s, -1);
    s = recordCursor(s, "a", 7);
    expect(currentEntry(s)?.line).toBe(7);
    s = navigateHistory(s, 1);
    expect(currentEntry(s)?.line).toBe(42);
  });

  it("現在位置と違うパスの記録は無視する（取り違え防止）", () => {
    const s = build("a", "b");
    expect(recordCursor(s, "a", 10)).toBe(s);
  });

  it("同じ値なら state を作り直さない（不要な再描画を避ける）", () => {
    const s = recordCursor(build("a"), "a", 5);
    expect(recordCursor(s, "a", 5)).toBe(s);
  });

  it("空の履歴でも壊れない", () => {
    expect(recordCursor(EMPTY_BROWSE_HISTORY, "a", 1)).toBe(EMPTY_BROWSE_HISTORY);
  });
});

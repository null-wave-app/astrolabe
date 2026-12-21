import { describe, expect, it } from "vitest";

import { EMPTY_BROWSE_HISTORY, pushHistory } from "./browseHistory";
import {
  dropBrowseState,
  emptyBrowseRepoState,
  swapBrowseState,
  type BrowseRepoState,
} from "./browsePerRepo";

/** 判別しやすい状態を作る補助。 */
function stateFor(path: string, openDir: string): BrowseRepoState {
  return {
    selectedPath: path,
    history: pushHistory(EMPTY_BROWSE_HISTORY, path),
    treeSelf: new Map([[openDir, true]]),
    treeCascade: new Map(),
  };
}

const A = "E:\\repos\\alpha";
const B = "E:\\repos\\beta";

describe("swapBrowseState", () => {
  it("切り替え時に今の状態を退避し、行き先は空で始まる", () => {
    const cur = stateFor("src/a.ts", "src");
    const r = swapBrowseState({}, A, cur, B);
    expect(r.byRepo[Object.keys(r.byRepo)[0]]).toBe(cur);
    expect(r.next.selectedPath).toBeNull();
    expect(r.next.history.entries).toHaveLength(0);
  });

  it("戻ってきたら退避した状態が復帰する（往復できる）", () => {
    const aState = stateFor("src/a.ts", "src");
    // A → B
    const toB = swapBrowseState({}, A, aState, B);
    // B で別のファイルを開いた状態を作り、B → A
    const bState = stateFor("lib/b.ts", "lib");
    const toA = swapBrowseState(toB.byRepo, B, bState, A);

    expect(toA.next.selectedPath).toBe("src/a.ts");
    expect(toA.next.treeSelf.get("src")).toBe(true);
    expect(toA.next.history.entries.map((e) => e.path)).toEqual(["src/a.ts"]);
    // B の分も残っているので、また B に行けば戻せる。
    const backToB = swapBrowseState(toA.byRepo, A, toA.next, B);
    expect(backToB.next.selectedPath).toBe("lib/b.ts");
  });

  it("同じリポジトリへの切替では状態を動かさない（タブ再選択で失わない）", () => {
    const cur = stateFor("src/a.ts", "src");
    const r = swapBrowseState({}, A, cur, A);
    expect(r.next).toBe(cur);
  });

  it("区切り文字や大小の差は同一リポジトリとして扱う", () => {
    const cur = stateFor("src/a.ts", "src");
    const r = swapBrowseState({}, A, cur, "e:/repos/alpha");
    expect(r.next).toBe(cur);
  });

  it("未オープン（null）からの切替は退避先が無く、行き先は空", () => {
    const r = swapBrowseState({}, null, emptyBrowseRepoState(), A);
    expect(Object.keys(r.byRepo)).toHaveLength(0);
    expect(r.next.selectedPath).toBeNull();
  });

  it("リポジトリを閉じる（null へ）ときも今の状態は退避される", () => {
    const cur = stateFor("src/a.ts", "src");
    const r = swapBrowseState({}, A, cur, null);
    expect(Object.values(r.byRepo)).toContain(cur);
    expect(r.next.selectedPath).toBeNull();
  });

  it("入力の byRepo を破壊しない", () => {
    const original: Record<string, BrowseRepoState> = {};
    swapBrowseState(original, A, stateFor("x", "y"), B);
    expect(Object.keys(original)).toHaveLength(0);
  });
});

describe("dropBrowseState", () => {
  it("指定リポジトリの保存分だけを捨てる", () => {
    const withA = swapBrowseState({}, A, stateFor("a", "a"), B);
    const withBoth = swapBrowseState(withA.byRepo, B, stateFor("b", "b"), A);
    expect(Object.keys(withBoth.byRepo)).toHaveLength(2);

    const dropped = dropBrowseState(withBoth.byRepo, A);
    expect(Object.keys(dropped)).toHaveLength(1);
    // 残っているのは B の分。
    expect(Object.values(dropped)[0].selectedPath).toBe("b");
  });

  it("null / 未保存のリポジトリを渡しても壊れない", () => {
    expect(Object.keys(dropBrowseState({}, null))).toHaveLength(0);
    expect(Object.keys(dropBrowseState({}, A))).toHaveLength(0);
  });
});

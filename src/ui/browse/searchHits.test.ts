import { describe, expect, it } from "vitest";

import type { GrepMatch } from "../../domain/types";
import {
  buildVisibleRows,
  flattenGroups,
  groupHitsByFile,
  splitMatchSegments,
  toggleCollapsedFile,
} from "./searchHits";

const hit = (path: string, line: number, text = "x"): GrepMatch => ({ path, line, text });

describe("groupHitsByFile", () => {
  it("ファイル単位にまとめ、ファイルの初出順を保つ", () => {
    const groups = groupHitsByFile([
      hit("src/b.ts", 3),
      hit("src/a.ts", 1),
      hit("src/b.ts", 9),
      hit("src/a.ts", 4),
    ]);
    expect(groups.map((g) => g.path)).toEqual(["src/b.ts", "src/a.ts"]);
    expect(groups[0].hits.map((h) => h.line)).toEqual([3, 9]);
    expect(groups[1].hits.map((h) => h.line)).toEqual([1, 4]);
  });

  it("ヒットが飛び飛びに来ても同じファイルへ畳む（git grep の並びに依存しない）", () => {
    const groups = groupHitsByFile([hit("a", 1), hit("b", 1), hit("a", 2), hit("c", 1), hit("a", 3)]);
    expect(groups.map((g) => g.path)).toEqual(["a", "b", "c"]);
    expect(groups[0].hits).toHaveLength(3);
  });

  it("空入力は空配列", () => {
    expect(groupHitsByFile([])).toEqual([]);
  });
});

describe("flattenGroups", () => {
  it("↑↓ 用の平坦列は、画面に出る順（グループ順→行順）と一致する", () => {
    const matches = [hit("src/b.ts", 3), hit("src/a.ts", 1), hit("src/b.ts", 9)];
    const flat = flattenGroups(groupHitsByFile(matches));
    expect(flat.map((h) => `${h.path}:${h.line}`)).toEqual([
      "src/b.ts:3",
      "src/b.ts:9",
      "src/a.ts:1",
    ]);
  });

  it("件数はヒット総数と一致する（選択インデックスの上限計算に使うため）", () => {
    const matches = [hit("a", 1), hit("a", 2), hit("b", 1)];
    expect(flattenGroups(groupHitsByFile(matches))).toHaveLength(matches.length);
  });
});

describe("buildVisibleRows / toggleCollapsedFile", () => {
  const groups = groupHitsByFile([
    hit("a.ts", 1),
    hit("a.ts", 2),
    hit("a.ts", 3),
    hit("b.ts", 10),
    hit("b.ts", 20),
  ]);

  it("折りたたみが無ければ全ヒットが並ぶ", () => {
    const rows = buildVisibleRows(groups, new Set());
    expect(rows.map((r) => `${r.path}:${r.hit.line}`)).toEqual([
      "a.ts:1",
      "a.ts:2",
      "a.ts:3",
      "b.ts:10",
      "b.ts:20",
    ]);
    expect(rows.every((r) => !r.collapsed)).toBe(true);
  });

  it("折りたたんだファイルは代表1行だけになる（↓で次のファイルへ飛べる）", () => {
    const rows = buildVisibleRows(groups, new Set(["a.ts"]));
    expect(rows.map((r) => `${r.path}:${r.hit.line}`)).toEqual(["a.ts:1", "b.ts:10", "b.ts:20"]);
    expect(rows[0].collapsed).toBe(true);
    expect(rows[1].collapsed).toBe(false);
  });

  it("全ファイル折りたたみ＝ファイル一覧として辿れる", () => {
    const rows = buildVisibleRows(groups, new Set(["a.ts", "b.ts"]));
    expect(rows.map((r) => r.path)).toEqual(["a.ts", "b.ts"]);
  });

  it("代表行は消さない（畳んだファイルを選べないと開き直せないため）", () => {
    const rows = buildVisibleRows(groups, new Set(["a.ts"]));
    expect(rows.some((r) => r.path === "a.ts")).toBe(true);
  });

  it("ヒットが空のグループは行を生まない", () => {
    expect(buildVisibleRows([{ path: "empty.ts", hits: [] }], new Set(["empty.ts"]))).toEqual([]);
  });

  it("toggleCollapsedFile は方向を決め打ちでき、元の集合を壊さない", () => {
    const before = new Set(["a.ts"]);
    const collapsed = toggleCollapsedFile(before, "b.ts", true);
    expect([...collapsed].sort()).toEqual(["a.ts", "b.ts"]);
    const expanded = toggleCollapsedFile(collapsed, "a.ts", false);
    expect([...expanded]).toEqual(["b.ts"]);
    // 入力は変更されない。
    expect([...before]).toEqual(["a.ts"]);
  });

  it("展開済みを開く / 折りたたみ済みを畳む は冪等", () => {
    expect([...toggleCollapsedFile(new Set(), "a.ts", false)]).toEqual([]);
    expect([...toggleCollapsedFile(new Set(["a.ts"]), "a.ts", true)]).toEqual(["a.ts"]);
  });
});

describe("splitMatchSegments", () => {
  const fixed = { regex: false, caseSensitive: false };

  it("固定文字列の一致を切り出す（大小無視）", () => {
    const segs = splitMatchSegments("let Needle = 1;", "needle", fixed);
    expect(segs).toEqual([
      { text: "let ", hit: false },
      { text: "Needle", hit: true },
      { text: " = 1;", hit: false },
    ]);
  });

  it("複数箇所の一致を全部切り出す", () => {
    const segs = splitMatchSegments("a-b-a", "a", fixed);
    expect(segs.filter((s) => s.hit).length).toBe(2);
    expect(segs.map((s) => s.text).join("")).toBe("a-b-a");
  });

  it("大小を区別する指定では一致しない", () => {
    const segs = splitMatchSegments("Needle", "needle", { regex: false, caseSensitive: true });
    expect(segs).toEqual([{ text: "Needle", hit: false }]);
  });

  it("固定文字列モードではメタ文字をリテラル扱いする", () => {
    const segs = splitMatchSegments("call foo(bar)", "foo(", fixed);
    expect(segs.find((s) => s.hit)?.text).toBe("foo(");
  });

  it("正規表現モードでは正規表現として扱う", () => {
    const segs = splitMatchSegments("id=42;", String.raw`\d+`, { regex: true, caseSensitive: false });
    expect(segs.find((s) => s.hit)?.text).toBe("42");
  });

  it("無効な正規表現は強調なしに落として本文は保つ", () => {
    const segs = splitMatchSegments("abc", "(unclosed", { regex: true, caseSensitive: false });
    expect(segs).toEqual([{ text: "abc", hit: false }]);
  });

  it("長さ0の一致でも無限ループせず本文を保つ", () => {
    const segs = splitMatchSegments("abc", "x*", { regex: true, caseSensitive: false });
    expect(segs.map((s) => s.text).join("")).toBe("abc");
  });

  it("一致が無ければ 1 区間のまま", () => {
    expect(splitMatchSegments("abc", "zzz", fixed)).toEqual([{ text: "abc", hit: false }]);
  });

  it("空文字/空パターンは素通し", () => {
    expect(splitMatchSegments("", "a", fixed)).toEqual([{ text: "", hit: false }]);
    expect(splitMatchSegments("abc", "", fixed)).toEqual([{ text: "abc", hit: false }]);
  });

  it("分割結果を連結すると必ず元の文字列に戻る（文字を落とさない）", () => {
    for (const [text, pat] of [
      ["aaa", "a"],
      ["xayaz", "a"],
      ["needle at start", "needle"],
      ["ends with needle", "needle"],
    ] as const) {
      expect(splitMatchSegments(text, pat, fixed).map((s) => s.text).join("")).toBe(text);
    }
  });
});

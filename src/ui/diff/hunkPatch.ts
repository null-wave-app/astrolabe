import type { DiffHunk, FileDiff } from "../../domain/diff";

// hunk 単位ステージング（git add -p 相当）用の最小 unified-diff パッチ生成。
// `workspace.applyPatch()`（backend で `git apply [--cached] [--reverse]` に渡す）に
// そのまま食わせられる形にする。git apply は空白 1 文字のズレも許容しないため、
// ヘッダ/プレフィックスの組み立てをここに集約し、必ずテストでカバーする。
//
// 既知の制約:
// - `\ No newline at end of file` は表現しない（DiffHunk/DiffLine がその情報を持たないため）。
//   最終行に改行がないファイルの末尾 hunk を適用すると git apply が context 行のズレを
//   検出する可能性があるが、backend 側で `git apply --recount` 相当の緩和を行う想定。
// - rename 検出（similarity index 等）は付与しない。oldPath/newPath が異なる場合でも
//   a/<oldPath> → b/<newPath> の素直な diff ヘッダのみを出す（hunk 単位ステージングの
//   対象は「作業ツリー変更」の modified hunk であり、rename 自体は対象外）。

/** 単一の DiffHunk から、その hunk だけを含む unified diff patch のテキストを組み立てる。 */
export function buildHunkPatch(fileDiff: FileDiff, hunk: DiffHunk): string {
  const oldPath = fileDiff.oldPath ?? fileDiff.newPath;
  const newPath = fileDiff.newPath;

  const lines: string[] = [
    `diff --git a/${oldPath} b/${newPath}`,
    `--- a/${oldPath}`,
    `+++ b/${newPath}`,
    `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
  ];

  for (const line of hunk.lines) {
    const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
    lines.push(`${prefix}${line.content}`);
  }

  return lines.map((line) => `${line}\n`).join("");
}

// ── 行単位ステージング（git add -p の行選択相当） ──────────────────────
//
// v1 スコープ: 「unstaged の変更行から選んだ一部を index にステージする」方向のみ実装。
// アンステージ（reverse 方向・index → working tree）の行単位版は未実装（follow-up）。
// 理由: reverse 方向は「選ばれなかった行をどちらの内容（index 版 or 加工後）で残すか」の
// 組み合わせが増え、正しさの検証（unit test）に十分な自信が持てる範囲を優先したため。
// 呼び出し側（HunkStagingPanel）もこれに合わせ、unstaged diff の時だけ行選択 UI を出す。
//
// `selectedLineKeys` は `hunk.lines` のインデックス（配列の添字）の集合。add/del 行のみ
// 意味を持つ（context 行は常にそのまま残るため選択有無を見ない）。

/**
 * 単一の DiffHunk のうち、`selectedLineKeys` で選ばれた add/del 行だけを
 * ステージ対象として含む unified-diff patch を組み立てる（`git apply --cached` 用、順方向）。
 *
 * 変換ルール:
 * - 選択された `+`（追加）行 → そのまま `+` として残す。
 * - 選択されなかった `+`（追加）行 → パッチから丸ごと落とす（まだステージしない）。
 * - 選択された `-`（削除）行 → そのまま `-` として残す。
 * - 選択されなかった `-`（削除）行 → ` `（context）に変換する
 *   （その行の削除はまだ index に反映しないので、index 側にはまだ存在している = 変更なし扱い）。
 * - context 行 → 常にそのまま残す。
 *
 * `@@ -oldStart,oldCount +newStart,newCount @@` の `oldStart`/`newStart` は元の hunk の値を
 * そのまま使う（この hunk が pre/post image のどこから始まるかは選択によって変わらない）。
 * `oldCount`/`newCount` は変換後の行集合から数え直す
 * （oldCount = 変換後の context 行数 + del 行数、newCount = 変換後の context 行数 + add 行数）。
 */
/**
 * 1 つの hunk について、`selectedLineKeys` に従って変換した本文行と、再計算した
 * `@@` の old/new 行数を返す。buildLinePatch（単一 hunk）と buildLinesPatch
 * （複数 hunk まとめ）で共用する。変換ルールは buildLinePatch の doc を参照。
 */
function buildSelectedHunkBody(
  hunk: DiffHunk,
  selectedLineKeys: ReadonlySet<number>,
): { body: string[]; oldCount: number; newCount: number } {
  const body: string[] = [];
  let oldCount = 0;
  let newCount = 0;

  hunk.lines.forEach((line, index) => {
    if (line.kind === "context") {
      body.push(` ${line.content}`);
      oldCount += 1;
      newCount += 1;
      return;
    }
    if (line.kind === "del") {
      if (selectedLineKeys.has(index)) {
        body.push(`-${line.content}`);
        oldCount += 1;
      } else {
        // 未選択の削除行: index にはまだこの行が残っているので context 扱いにする。
        body.push(` ${line.content}`);
        oldCount += 1;
        newCount += 1;
      }
      return;
    }
    // line.kind === "add"
    if (selectedLineKeys.has(index)) {
      body.push(`+${line.content}`);
      newCount += 1;
    }
    // 未選択の追加行はパッチに含めない（まだステージしない）。
  });

  return { body, oldCount, newCount };
}

export function buildLinePatch(
  fileDiff: FileDiff,
  hunk: DiffHunk,
  selectedLineKeys: ReadonlySet<number>,
): string {
  const oldPath = fileDiff.oldPath ?? fileDiff.newPath;
  const newPath = fileDiff.newPath;

  const { body, oldCount, newCount } = buildSelectedHunkBody(hunk, selectedLineKeys);

  const header = [
    `diff --git a/${oldPath} b/${newPath}`,
    `--- a/${oldPath}`,
    `+++ b/${newPath}`,
    `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`,
  ];

  return [...header, ...body].map((line) => `${line}\n`).join("");
}

/**
 * 複数 hunk にまたがる行選択を、1 つのファイルヘッダ + 選択のある各 hunk からなる
 * 単一パッチにまとめる（`git apply --cached` 用、順方向）。各 hunk の行変換は
 * buildLinePatch と同じ（buildSelectedHunkBody を共用）。
 *
 * - 選択行が 1 つも無い hunk は含めない（純 context の no-op hunk を出さない）。
 * - どの hunk にも選択が無ければ `null` を返す（呼び出し側で applyPatch をスキップ）。
 * - `selections` は必ずファイル先頭からの hunk 順で渡すこと（git apply は hunk が
 *   ファイル内の出現順に並んでいることを要求する）。
 */
export function buildLinesPatch(
  fileDiff: FileDiff,
  selections: Iterable<{ hunk: DiffHunk; keys: ReadonlySet<number> }>,
): string | null {
  const oldPath = fileDiff.oldPath ?? fileDiff.newPath;
  const newPath = fileDiff.newPath;

  const sections: string[] = [];
  for (const { hunk, keys } of selections) {
    if (keys.size === 0) continue;
    const { body, oldCount, newCount } = buildSelectedHunkBody(hunk, keys);
    sections.push(`@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`);
    sections.push(...body);
  }

  if (sections.length === 0) return null;

  const header = [
    `diff --git a/${oldPath} b/${newPath}`,
    `--- a/${oldPath}`,
    `+++ b/${newPath}`,
  ];

  return [...header, ...sections].map((line) => `${line}\n`).join("");
}

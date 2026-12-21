/**
 * Git コンフリクトマーカーのパース・解決（pure / framework-agnostic）。
 *
 * マージ競合ファイルは以下のマーカーで区切られる:
 *
 *   <<<<<<< HEAD          ← ours 開始
 *   ours の行
 *   ||||||| base          ← （diff3 のときだけ）base セクション開始
 *   base の行
 *   =======               ← 区切り
 *   theirs の行
 *   >>>>>>> branch        ← theirs 終了
 *
 * ここでは「どちら側を採用するか（ours / theirs / both）」を選んでブロックを
 * 畳み込む。UI（StagingView）の "両方" アクションが writeFile 前に呼ぶ。
 * 非競合行・改行コードはそのまま保つ。
 */

// マーカー判定（行頭が 7 連記号。後ろにラベルが続くことがある）。
const OURS_START = /^<<<<<<</;
const BASE_START = /^\|\|\|\|\|\|\|/;
const DIVIDER = /^=======/;
const THEIRS_END = /^>>>>>>>/;

/** `<<<<<<< … ======= … >>>>>>>` ブロックを 1 つ以上含むか。 */
export function hasConflictMarkers(text: string): boolean {
  const lines = text.split("\n");
  let sawStart = false;
  let sawDivider = false;
  for (const line of lines) {
    if (OURS_START.test(line)) {
      sawStart = true;
      sawDivider = false;
    } else if (sawStart && DIVIDER.test(line)) {
      sawDivider = true;
    } else if (sawStart && sawDivider && THEIRS_END.test(line)) {
      return true;
    }
  }
  return false;
}

type Choice = "ours" | "theirs" | "both";

/**
 * 各コンフリクトブロックを選択した側に畳み込む。
 * - ours:  `<<<<<<<` と `|||||||`（無ければ `=======`）の間の行。
 * - theirs: `=======` と `>>>>>>>` の間の行。
 * - both:  ours の行 → theirs の行（マーカーは除去）。
 * diff3 の base セクション（`|||||||`〜`=======`）は常に無視する。
 * 非競合行はそのまま。行末の改行/改行コードは元テキストのまま保つ
 * （split("\n") で分割し、そのまま join するため CRLF の \r も温存される）。
 */
export function resolveConflicts(text: string, choice: Choice): string {
  const lines = text.split("\n");
  const out: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!OURS_START.test(line)) {
      out.push(line);
      i++;
      continue;
    }

    // コンフリクトブロックを走査。
    const ours: string[] = [];
    const theirs: string[] = [];
    // section: 現在読んでいる区画。base 区画は捨てる。
    let section: "ours" | "base" | "theirs" = "ours";
    i++; // `<<<<<<<` 行を消費。

    while (i < lines.length && !THEIRS_END.test(lines[i])) {
      const cur = lines[i];
      if (BASE_START.test(cur)) {
        section = "base";
      } else if (DIVIDER.test(cur)) {
        section = "theirs";
      } else if (section === "ours") {
        ours.push(cur);
      } else if (section === "theirs") {
        theirs.push(cur);
      }
      // section === "base" の行は捨てる。
      i++;
    }
    // `>>>>>>>` 行（あれば）を消費。末尾でマーカーが欠けていても安全に抜ける。
    if (i < lines.length) i++;

    if (choice === "ours") {
      out.push(...ours);
    } else if (choice === "theirs") {
      out.push(...theirs);
    } else {
      out.push(...ours, ...theirs);
    }
  }

  return out.join("\n");
}

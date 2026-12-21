/**
 * マージ競合マーカー入りテキストを行単位で分類する純関数（Monaco decoration 用）。
 * `<<<<<<<`〜`=======` を ours、`=======`〜`>>>>>>>` を theirs、マーカー行自体を marker とする。
 * diff3 の base 区切り `|||||||` もマーカー扱いにする（base ブロックは ours 色のまま／簡易）。
 * マーカーが無ければ空配列。Monaco 非依存なのでユニットテスト可能。
 */

export type ConflictLineKind = "ours" | "theirs" | "marker";

export interface ConflictLine {
  /** 1-based 行番号。 */
  line: number;
  kind: ConflictLineKind;
}

export function parseConflictLines(text: string): ConflictLine[] {
  if (!text || (!text.includes("<<<<<<<") && !text.includes(">>>>>>>"))) return [];

  const out: ConflictLine[] = [];
  let state: "none" | "ours" | "theirs" = "none";

  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ln = i + 1;

    if (line.startsWith("<<<<<<<")) {
      state = "ours";
      out.push({ line: ln, kind: "marker" });
    } else if (state !== "none" && line.startsWith("|||||||")) {
      // diff3 の base 区切り。マーカー扱い（state は ours のまま）。
      out.push({ line: ln, kind: "marker" });
    } else if (state !== "none" && line.startsWith("=======")) {
      state = "theirs";
      out.push({ line: ln, kind: "marker" });
    } else if (state !== "none" && line.startsWith(">>>>>>>")) {
      out.push({ line: ln, kind: "marker" });
      state = "none";
    } else if (state === "ours") {
      out.push({ line: ln, kind: "ours" });
    } else if (state === "theirs") {
      out.push({ line: ln, kind: "theirs" });
    }
  }
  return out;
}

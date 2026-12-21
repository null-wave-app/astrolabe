import { tr } from "../../lib/i18n";
import { useMemo, useState } from "react";

import type { DiffHunk, DiffLine, FileDiff } from "../../domain/diff";

/**
 * 1 ファイル分の diff を GitHub 風の unified（インライン）差分として描画する軽量ビュー。
 *
 * Monaco を一切使わず、すでに取得済みの FileDiff.hunks（DiffLine 配列）を素の div で描く。
 * これにより:
 *  - 高さが内容ぴったりになる（3 行の変更に h-96 の空白を割かない）。
 *  - wheel スクロールを奪う重い Monaco が並ばないので、親スクローラーで端から端まで
 *    連続スクロールできる（「一致ファイル全部」を上から下まで一気にレビューできる）。
 *
 * トレードオフ: これは quick-scan 用の unified 表示なので、DiffToolbar の Inline/Side-by-side
 * や 全文/空白無視トグルは効かない（それらは「選択ファイルのみ」の Monaco ビュー専用）。意図的。
 */

/** 1 行分の gutter 記号と背景クラス。add=緑 / del=赤 / context=無地。 */
function lineStyle(kind: DiffLine["kind"]): { sign: string; row: string } {
  if (kind === "add") return { sign: "+", row: "bg-success/15" };
  if (kind === "del") return { sign: "-", row: "bg-error/15" };
  return { sign: " ", row: "" };
}

/** DiffHunk から描画用の行データ（旧/新の行番号付き）を作る純粋関数。テスト対象。 */
export interface UnifiedRow {
  kind: DiffLine["kind"];
  /** 旧側の行番号（add 行では null）。 */
  oldNo: number | null;
  /** 新側の行番号（del 行では null）。 */
  newNo: number | null;
  content: string;
}

export function hunkToRows(hunk: DiffHunk): UnifiedRow[] {
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  return hunk.lines.map((line) => {
    if (line.kind === "add") {
      return { kind: line.kind, oldNo: null, newNo: newNo++, content: line.content };
    }
    if (line.kind === "del") {
      return { kind: line.kind, oldNo: oldNo++, newNo: null, content: line.content };
    }
    return { kind: line.kind, oldNo: oldNo++, newNo: newNo++, content: line.content };
  });
}

/** hunk ヘッダー行 "@@ -a,b +c,d @@"。 */
function hunkHeader(hunk: DiffHunk): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
}

/** 変更行(add+del)がこの数を超えたら既定で折りたたむ閾値。 */
const COLLAPSE_THRESHOLD = 300;

function GutterNo({ n }: { n: number | null }) {
  return (
    <span className="inline-block w-10 shrink-0 select-none pr-2 text-right opacity-40">
      {n ?? ""}
    </span>
  );
}

export function UnifiedDiffView({ file }: { file: FileDiff }) {
  const changedLines = useMemo(() => {
    let n = 0;
    for (const h of file.hunks) for (const l of h.lines) if (l.kind !== "context") n++;
    return n;
  }, [file]);

  // 巨大な差分（300 変更行超）は既定で折りたたみ、DOM ノード数の暴発を防ぐ。
  const [expanded, setExpanded] = useState(false);
  const heavy = changedLines > COLLAPSE_THRESHOLD;

  if (file.isBinary) {
    return <div className="px-3 py-1.5 text-xs opacity-50">{tr("branchDiffModal.binaryFileNoDiff")}</div>;
  }
  if (file.omitted) {
    return <div className="px-3 py-1.5 text-xs opacity-50">{tr("branchDiffModal.theDiffWasAbbreviated")}</div>;
  }
  if (file.hunks.length === 0) {
    return <div className="px-3 py-1.5 text-xs opacity-50">{tr("branchDiffModal.noChanges")}</div>;
  }

  if (heavy && !expanded) {
    return (
      <div className="px-3 py-1.5 text-xs opacity-70">
        <button
          type="button"
          className="btn btn-xs btn-ghost border border-base-300"
          onClick={() => setExpanded(true)}
        >
          {tr("branchDiffModal.expand")}{changedLines} {tr("branchDiffModal.changedLines")}
        </button>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto font-mono text-xs leading-5">
      {file.hunks.map((hunk, hi) => (
        <div key={`${hunk.oldStart}-${hunk.newStart}-${hi}`}>
          <div className="whitespace-pre bg-info/10 px-2 py-0.5 text-info/80">
            {hunkHeader(hunk)}
          </div>
          {hunkToRows(hunk).map((row, ri) => {
            const { sign, row: rowBg } = lineStyle(row.kind);
            return (
              <div key={ri} className={`flex whitespace-pre ${rowBg}`}>
                <GutterNo n={row.oldNo} />
                <GutterNo n={row.newNo} />
                <span className="w-4 shrink-0 select-none text-center opacity-60">{sign}</span>
                <span>{row.content}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

import { tr } from "../../lib/i18n";
import { useMemo, useState } from "react";

import { useAppStore, type DiffViewMode } from "../../store/app";
import { renderMarkdownBlock as renderBlock } from "./MarkdownBlock";
import { TextDiffSurfaceView, useFileContentOrEmpty } from "./DiffSurfaceView";
import type { DiffTextSurfaceComponent } from "./diffRouting";
import type { DiffTarget } from "./diffTarget";
import { diffMarkdownBlocks, type BlockDiffEntry } from "./markdownDiff";

type Mode = "text" | "preview";
type BlockStatus = BlockDiffEntry["status"];

const NOTE = "flex flex-1 items-center justify-center p-4 text-xs opacity-70";

/** 差分色（green/red）は明示的に固定する。daisyUI の success/error は
 * テーマによって別色に remap されうるため、diff の意味と色の対応をテーマ非依存にしたい。
 * 色は「背景の淡いタイント」だけで表現する（border-l-4 等の枠線は使わない）。
 * blockquote(`>`) 自体も border-l-4 で描画されるため、ステータス側にも枠線を使うと
 * 「引用っぽい見た目」と「差分あり」の区別がつかなくなる（旧実装で clash していた点）。
 * 背景色だけにすることで、blockquote は blockquote の見た目のまま、diff 状態は
 * 完全に独立した背景タイントとして重ねて見える。 */
const NEW_TINT = "bg-green-500/15";
const OLD_TINT = "bg-red-500/15";
const TINT_BY_STATUS: Record<BlockStatus, string> = {
  same: "",
  added: NEW_TINT,
  removed: OLD_TINT,
  modified: "", // modified は old 行/new 行それぞれに別々のタイントを付けるので、外枠は無色。
};

/** ブロックが無い(added 側に oldBlock が無い、removed 側に newBlock が無い)ときの
 * 埋め草。SideBySide で行の高さを両カラムで揃えるための「なし」プレースホルダ。 */
function EmptyCell() {
  return <div className="px-2 py-1 text-xs italic opacity-30">—</div>;
}

/**
 * Inline プレビュー: 新しい Markdown を縦一列に積んで表示し、変更ブロックを
 * 背景タイントで示す。追加=緑背景、削除=赤背景、変更=旧(赤背景)→新(緑背景)を
 * 上下に積む(レイアウトで示すのではなく、あくまで背景色が一次情報)。
 */
function MarkdownPreviewInline({ entries }: { entries: BlockDiffEntry[] }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 text-sm">
      {entries.map((entry, i) => {
        if (entry.status === "modified") {
          return (
            <div key={i}>
              <div className={`px-2 py-1 ${OLD_TINT}`}>{renderBlock(entry.oldBlock ?? "", `mo-${i}`)}</div>
              <div className={`border-t border-dashed border-base-300 px-2 py-1 ${NEW_TINT}`}>
                {renderBlock(entry.newBlock ?? "", `mn-${i}`)}
              </div>
            </div>
          );
        }
        const text =
          entry.status === "removed" ? (entry.oldBlock ?? "") : (entry.newBlock ?? entry.oldBlock ?? "");
        return (
          <div key={i} className={`px-2 py-1 ${TINT_BY_STATUS[entry.status]}`}>
            {renderBlock(text, `${entry.status}-${i}`)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * SideBySide プレビュー: 旧レンダリング済み Markdown | 新レンダリング済み Markdown を
 * 実際に二カラムで並べる(旧実装は名前だけ side-by-side でレイアウトが伴っていなかった
 * 問題の修正)。CSS Grid(grid-cols-2)に entries を [旧セル, 新セル] の順でフラットに
 * 並べることで、各 entry が自動的に 1 グリッド行になり、行の高さは左右セルの高い方に
 * 揃う＝見た目上の「同じ行」が左右で対応する。
 */
function MarkdownPreviewSideBySide({ entries }: { entries: BlockDiffEntry[] }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid shrink-0 grid-cols-2 divide-x divide-base-300 border-b border-base-300 text-[10px] opacity-70">
        <div className="px-2 py-0.5">{tr("htmlPreviewView.before")}</div>
        <div className="px-2 py-0.5">{tr("htmlPreviewView.after")}</div>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-base-300 overflow-auto text-sm">
        {entries.flatMap((entry, i) => {
          const oldTint = entry.status === "removed" || entry.status === "modified" ? OLD_TINT : "";
          const newTint = entry.status === "added" || entry.status === "modified" ? NEW_TINT : "";
          return [
            <div key={`o-${i}`} className={`px-2 py-1 ${oldTint}`}>
              {entry.oldBlock !== undefined ? renderBlock(entry.oldBlock, `o-${i}`) : <EmptyCell />}
            </div>,
            <div key={`n-${i}`} className={`px-2 py-1 ${newTint}`}>
              {entry.newBlock !== undefined ? renderBlock(entry.newBlock, `n-${i}`) : <EmptyCell />}
            </div>,
          ];
        })}
      </div>
    </div>
  );
}

/**
 * diff-colored Markdown プレビュー本体。diffViewMode(ストア共通: アプリの他の差分ビュー
 * と同じ Inline/Side-by-side トグルを再利用する)に応じて Inline / SideBySide を切り替える。
 */
function MarkdownPreviewDiff({
  oldText,
  newText,
  viewMode,
}: {
  oldText: string;
  newText: string;
  viewMode: DiffViewMode;
}) {
  const entries = useMemo(() => diffMarkdownBlocks(oldText, newText), [oldText, newText]);

  if (entries.length === 0) {
    return <div className={NOTE}>{tr("browseTextViewer.noContent")}</div>;
  }

  return viewMode === "sideBySide" ? (
    <MarkdownPreviewSideBySide entries={entries} />
  ) : (
    <MarkdownPreviewInline entries={entries} />
  );
}

/**
 * .md/.markdown の差分ビュー。[Text | プレビュー] トグルで切り替える(既定: プレビュー)。
 * - Text: 従来の「差分」タブ。TextSurface(既定 TextDiffSurfaceView = Monaco)をそのまま
 *   埋め込む生テキスト差分(逃げ道として維持)。
 * - プレビュー(既定): 新 Markdown をレンダリングし、ブロック差分で背景タイント表示する。
 *   Inline/SideBySide はアプリ共通の diffViewMode(ストア)を再利用するので、他の差分ビュー
 *   (Monaco 側)と同じトグル感覚で切り替えられる。
 * 追加/削除ファイル(片側 ref===null)は useFileContentOrEmpty が synthetic な空文字列を
 * 返すので、diffMarkdownBlocks が自然に全ブロック added/removed として扱う。
 *
 * TextSurface は呼び出し側が差し替え可能(既定 TextDiffSurfaceView)。BranchDiffSurface は
 * HunkStagingPanel を含まない MonacoBranchDiffSurface を渡す（DiffTextSurfaceComponent 参照）。
 */
export function MarkdownDiffView({
  target,
  TextSurface = TextDiffSurfaceView,
}: {
  target: DiffTarget;
  TextSurface?: DiffTextSurfaceComponent;
}) {
  const repoPath = useAppStore((s) => s.repoPath);
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  const setDiffViewMode = useAppStore((s) => s.setDiffViewMode);
  const [mode, setMode] = useState<Mode>("preview");

  const original = useFileContentOrEmpty(repoPath, target.originalPath, target.originalRef);
  const modified = useFileContentOrEmpty(repoPath, target.modifiedPath, target.modifiedRef);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {(original.isError || modified.isError) && (
        <p className="px-2 py-1 text-xs text-error">{tr("fileHistoryModal.failedToRetrieveDiff")}</p>
      )}

      <div className="flex items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
        <div className="join">
          <button
            type="button"
            aria-pressed={mode === "text"}
            className={`join-item btn btn-xs ${mode === "text" ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setMode("text")}
          >
            Text
          </button>
          <button
            type="button"
            aria-pressed={mode === "preview"}
            className={`join-item btn btn-xs ${mode === "preview" ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setMode("preview")}
          >
            {tr("browseTextViewer.preview")}
          </button>
        </div>

        {mode === "preview" && (
          <div className="join">
            <button
              type="button"
              aria-pressed={diffViewMode === "inline"}
              className={`join-item btn btn-xs ${diffViewMode === "inline" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setDiffViewMode("inline")}
            >
              Inline
            </button>
            <button
              type="button"
              aria-pressed={diffViewMode === "sideBySide"}
              className={`join-item btn btn-xs ${diffViewMode === "sideBySide" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setDiffViewMode("sideBySide")}
            >
              SideBySide
            </button>
          </div>
        )}
      </div>

      {mode === "text" ? (
        <TextSurface target={target} />
      ) : !original.data || !modified.data ? (
        <div className={NOTE}>{tr("app.loading")}</div>
      ) : (
        <MarkdownPreviewDiff oldText={original.data.text} newText={modified.data.text} viewMode={diffViewMode} />
      )}
    </div>
  );
}

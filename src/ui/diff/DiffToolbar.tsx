import { tr } from "../../lib/i18n";
import type { ReactNode } from "react";

import { useAppStore, type DiffViewMode } from "../../store/app";
import { LanguagePicker, SHOW_LANGUAGE_PICKER } from "./LanguagePicker";

/**
 * 差分ツールバーの共通コントロール（空白無視 + Inline/Side-by-side セグメント）。
 * ペインとモーダルの両方で使う。右端に追加ボタン（拡大 / 閉じる）を children で差し込む。
 */
export function DiffToolbar({
  title,
  path,
  children,
}: {
  title?: string | null;
  path?: string | null;
  children?: ReactNode;
}) {
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  const setDiffViewMode = useAppStore((s) => s.setDiffViewMode);
  const ignoreWhitespace = useAppStore((s) => s.ignoreWhitespace);
  const setIgnoreWhitespace = useAppStore((s) => s.setIgnoreWhitespace);
  const diffContentMode = useAppStore((s) => s.diffContentMode);
  const setDiffContentMode = useAppStore((s) => s.setDiffContentMode);
  const isPsd = /\.psd$/i.test(path ?? title ?? "");

  const modeButton = (mode: DiffViewMode, label: string) => {
    const active = diffViewMode === mode;
    return (
      <button
        type="button"
        aria-pressed={active}
        className={`join-item btn btn-xs ${
          active ? "btn-primary" : "btn-ghost border border-base-300"
        }`}
        onClick={() => setDiffViewMode(mode)}
      >
        {label}
      </button>
    );
  };

  const contentModeButton = (mode: "diff" | "full", label: string) => {
    const active = diffContentMode === mode;
    return (
      <button
        type="button"
        aria-pressed={active}
        className={`join-item btn btn-xs ${
          active ? "btn-primary" : "btn-ghost border border-base-300"
        }`}
        onClick={() => setDiffContentMode(mode)}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="flex items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
      <span className="min-w-0 flex-1 truncate opacity-80" title={title ?? undefined}>
        {title ?? tr("diffSurfaceView.selectAFile")}
      </span>

      {/* [差分 | 全文]: どちらも表示しているのは diff（差分ハイライト付き）。違いは
          MonacoDiffSurface.showDiff() に渡す hideUnchangedRegions の有無だけ。
          差分 = 変更箇所のみ（hideUnchangedRegions: true で変わっていない行を折りたたみ、
          hunk + 前後の少しの context だけが見える）。
          全文 = 同じ diff を折りたたまずに全展開（hideUnchangedRegions: false）。
          生ファイル表示（showFile()）ではないため、inline/side-by-side・空白無視の
          コントロールは全文モードでも引き続き有効。
          ※ hunk 単位ステージング（git add -p 相当）は DiffSurfaceView 内の
          HunkStagingPanel（ツールバー直下のストリップ）が別途提供する。ここでの
          [差分|全文] はあくまで表示の折りたたみ切り替え。 */}
      <div className="join shrink-0" title={tr("diffToolbar.diffCollapseUnchangedSectionsFullText")}>
        {contentModeButton("diff", tr("branchDiffModal.diff"))}
        {contentModeButton("full", tr("diffToolbar.full"))}
      </div>

      {!isPsd && (
        <button
          type="button"
          aria-pressed={ignoreWhitespace}
          className={`btn btn-xs ${
            ignoreWhitespace ? "btn-primary" : "btn-ghost border border-base-300"
          }`}
          title={tr("diffToolbar.ignoreLeadingAndTrailingWhitespaceMonaco")}
          onClick={() => setIgnoreWhitespace(!ignoreWhitespace)}
        >
          {tr("diffToolbar.ignoreWhitespace")}
        </button>
      )}

      <div className="join shrink-0">
        {modeButton("inline", "Inline")}
        {modeButton("sideBySide", "Side-by-side")}
      </div>

      {/* 構文ハイライト言語オーバーライド（空=auto=拡張子判定）。
          現在は非表示（SHOW_LANGUAGE_PICKER=false）。理由は LanguagePicker.tsx 参照。 */}
      {SHOW_LANGUAGE_PICKER && <LanguagePicker />}

      {children}
    </div>
  );
}

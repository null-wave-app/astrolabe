import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";

import type { FileContent } from "../../domain/diff";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";

export interface RawFileEditorCardProps {
  /** Monaco の language 判定に使う仮想パス（拡張子が無ければ plaintext）。 */
  virtualPath: string;
  /** マウント時点で流し込む内容。呼び出し側は key= でスコープ/ファイル切り替え時に
   *  このコンポーネント自体を作り直す想定（EditFileModal 等と同じ「開き直し」パターン）。 */
  content: string;
  loading: boolean;
  loadError?: string | null;
  readOnly: boolean;
  readOnlyReason?: string;
  /** 解決済み絶対パス（config タブのみ表示）。undefined なら非表示。 */
  pathLabel?: string;
  saving: boolean;
  saveError?: string | null;
  saveSuccess?: string | null;
  onSave: (value: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** エディタ本体の高さ（Tailwind クラス）。既定は h-[360px]。 */
  editorHeightClassName?: string;
}

/**
 * 単一ファイルの生テキスト編集カード（#2 config / ignore / attribute 共用）。
 * EditFileModal / SshConfigEditModal と同じ MonacoDiffSurface.showFile()/getFileValue()
 * パターン（差分ではなく単一ファイルの生テキスト編集）をモーダル/タブの中で使う。
 */
export function RawFileEditorCard({
  virtualPath,
  content,
  loading,
  loadError,
  readOnly,
  readOnlyReason = tr("rawFileEditorCard.readOnly"),
  pathLabel,
  saving,
  saveError,
  saveSuccess,
  onSave,
  onDirtyChange,
  editorHeightClassName = "h-[360px]",
}: RawFileEditorCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);
  const [dirty, setDirty] = useState(false);

  // このコンポーネントのインスタンス寿命の間だけ Monaco サーフェスを持つ
  // （呼び出し側が key= で切り替えるたびに作り直される）。
  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, []);

  // 読み込み完了時に内容を流し込む。以後は保存/破棄ボタンを経由しない限り上書きしない
  // （バックグラウンド再取得で編集中の内容が消えないよう、アプリ全体で
  //  refetchOnWindowFocus は無効化されている）。
  useEffect(() => {
    if (loading) return;
    const file: FileContent = {
      path: virtualPath,
      text: content,
      encoding: "utf-8",
      isBinary: false,
      omitted: false,
    };
    surfaceRef.current?.showFile(file, { readOnly });
    setDirty(false);
    onDirtyChange?.(false);
    surfaceRef.current?.onFileChange((text) => {
      const isDirty = text !== content;
      setDirty(isDirty);
      onDirtyChange?.(isDirty);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, content, readOnly, virtualPath]);

  const save = () => {
    if (readOnly || saving) return;
    const value = surfaceRef.current?.getFileValue() ?? "";
    onSave(value);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {pathLabel !== undefined && (
        <div className="flex shrink-0 items-center gap-1.5 text-xs opacity-60">
          <span>{tr("rawFileEditorCard.path")}</span>
          <code className="min-w-0 flex-1 truncate rounded bg-base-200 px-1 font-mono">
            {pathLabel || tr("rawFileEditorCard.unresolved")}
          </code>
        </div>
      )}

      <div
        className={`relative ${editorHeightClassName} shrink-0 overflow-hidden rounded-md border border-base-300`}
      >
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-base-100/70 text-sm opacity-70">
            {tr("rawFileEditorCard.loading")}
          </div>
        )}
        {loadError && !loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-base-100/90 p-4 text-center text-sm text-error">
            {loadError}
          </div>
        )}
        <div ref={containerRef} className="relative h-full w-full" />
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="min-w-0 flex-1 truncate text-xs">
          {readOnly ? (
            <span className="text-warning">{readOnlyReason}</span>
          ) : dirty ? (
            <span className="opacity-60">{tr("rawFileEditorCard.unsavedChanges")}</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {saveError && <span className="max-w-64 truncate text-xs text-error">{saveError}</span>}
          {saveSuccess && <span className="text-xs text-success">✓ {saveSuccess}</span>}
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={readOnly || saving || loading}
            onClick={save}
          >
            {saving && <span className="loading loading-spinner loading-xs" />}
            {tr("gitSettingsTab.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

import { tr } from "../../lib/i18n";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import type { FileContent } from "../../domain/diff";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";

export interface SshConfigEditModalProps {
  open: boolean;
  /** 開いた時点の ~/.ssh/config の内容。 */
  content: string;
  busy?: boolean;
  error?: string | null;
  onSave: (value: string) => void;
  onClose: () => void;
}

// ssh_config 専用の Monaco 言語は用意されていない。languageFromPath は拡張子の
// 無いパスを渡すと plaintext にフォールバックするため、仮想パスは拡張子なしの
// "ssh_config" とする（タブ見出し的な意味づけのみで、実際のハイライトは plaintext）。
const VIRTUAL_PATH = "ssh_config";

/**
 * ~/.ssh/config の生テキストをほぼフルスクリーンの Monaco エディタで編集するモーダル。
 * EditFileModal.tsx と同じパターン（開いている間だけ MonacoDiffSurface を生成・破棄し、
 * showFile()/getFileValue() で読み書きする）。SshHostsSection の「生テキストで編集」
 * ボタンから開き、保存で workspace.writeSshConfig() を呼ぶのは呼び出し側の責務。
 */
export function SshConfigEditModal({
  open,
  content,
  busy = false,
  error = null,
  onSave,
  onClose,
}: SshConfigEditModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);

  // 開いている間だけ独立した MonacoDiffSurface を生成・破棄する。
  useEffect(() => {
    if (!open) return;
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, [open]);

  // 開いた時点の内容を standalone editor に流し込む。
  useEffect(() => {
    if (!open) return;
    const file: FileContent = {
      path: VIRTUAL_PATH,
      text: content,
      encoding: "utf-8",
      isBinary: false,
      omitted: false,
    };
    surfaceRef.current?.showFile(file, { readOnly: false });
  }, [open, content]);

  const close = () => {
    if (busy) return;
    onClose();
  };

  const save = () => {
    if (busy) return;
    const value = surfaceRef.current?.getFileValue() ?? "";
    onSave(value);
  };

  // Escape で閉じる（保存中は無視）。
  //
  // このモーダルは設定モーダルの DOM 内に重なって描画され、設定モーダルも window で
  // Escape を監視している。両者とも window リスナーのため、素朴に登録すると Esc 1 回で
  // このモーダルと設定モーダルの両方が閉じてしまう（＝生テキスト編集を閉じると設定ごと
  // 消える）。そこで capture フェーズで先に受け取り、stopImmediatePropagation で設定側の
  // window リスナー（bubble フェーズ）へ到達させない。これでこのモーダルだけが閉じる。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, busy]);

  if (!open) return null;

  // 設定モーダルの DOM 内に描画すると、daisyUI の .modal-box が持つ transform が
  // containing block になり、この position:fixed モーダルが親モーダルの矩形でクリップ
  // される（右端の ✕ が見切れる真因）。body 直下へポータルして親の transform から逃がす。
  // ただし body 直下だと設定モーダル(.modal は z-index:999)と同レベルになり奥に潜って
  // 操作できなくなるため、z を明示的に上げて設定モーダルより前面に出す。
  return createPortal(
    <div className="modal modal-open z-[1200]" role="dialog">
      {/* overflow-hidden はここには付けない: modal-box は角丸のため、右上隅の丸みに
          円形の ✕ ボタンが重なると overflow-hidden で切り取られてしまう。ヘッダ／フッタが
          Monaco を上下から挟むので Monaco が角丸に触れることはなく、はみ出しは下の Monaco
          ラッパー側の overflow-hidden で抑える。これで ✕ はどのサイズでも必ず全体が見える。 */}
      {/* daisyUI の .modal-box は既定で overflow-y:auto（横も auto 扱いでクリップ）。
          角丸右上に円形 ✕ が重なって切れるので overflow-visible で上書きする。中身は
          header/footer(shrink-0) + monaco(flex-1・自前で overflow-hidden) で 90vh に収まり
          はみ出さないため visible にしても崩れない。 */}
      <div className="modal-box flex h-[90vh] max-h-[90vh] w-[95vw] max-w-[95vw] flex-col overflow-visible p-0">
        <div className="flex shrink-0 items-center justify-between border-b border-base-300 px-3 py-1.5 text-xs">
          <span className="opacity-80">{tr("sshConfigEditModal.editSshConfig")}</span>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-neutral"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            disabled={busy}
            onClick={close}
          >
            ✕
          </button>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* MonacoDiffSurface.mount() は el.style.position を inline で "relative" に
              揃える（EditFileModal と同じ）ため、ここは absolute/inset-0 ではなく
              flex-1 min-h-0 で実高さを確保する。 */}
          <div ref={containerRef} className="relative min-h-0 flex-1" />
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-base-300 px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-xs text-error">{error}</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              disabled={busy}
              onClick={close}
            >
              {tr("confirmDialog.cancel")}
            </button>
            <button type="button" className="btn btn-xs btn-primary" disabled={busy} onClick={save}>
              {busy && <span className="loading loading-spinner loading-xs" />}
              {tr("gitSettingsTab.save")}
            </button>
          </div>
        </div>
      </div>
      {/* backdrop クリックはこのモーダルだけを閉じる。念のため親（設定モーダル）側の
          ハンドラへイベントが伝播しないよう stopPropagation する。 */}
      <div
        className="modal-backdrop"
        onClick={(e) => {
          e.stopPropagation();
          close();
        }}
      />
    </div>,
    document.body,
  );
}

import { tr } from "../../lib/i18n";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import { commandLogPath, commandLogTail } from "../../lib/breadcrumbs";
import { copyText } from "../../lib/clipboard";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";

/**
 * 監査ログ（JSONL）の末尾を Monaco で開いて読むモーダル。
 *
 * クラッシュ後に「ログはここにあります」とパスだけ案内しても、結局エクスプローラを
 * 開いて別エディタで開く手間がかかる。中身はただのテキストで、Monaco も
 * モーダルも既にあるので、その場で開けるようにする。
 *
 * 末尾だけ取得する（既定 512KB）: 知りたいのは常に落ちる直前で、ログは 5MB で
 * ローテーションするため全部渡すとエディタが重くなる。
 * 読み取り専用。Monaco なので Ctrl+F でそのまま検索できる。
 */
export function CommandLogModal({ onClose }: { onClose: () => void }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);

  const tailQuery = useQuery({
    // リポジトリに依存しない（アプリ全体のログ）ので repoPath は含めない。
    queryKey: ["commandLogTail"],
    queryFn: () => commandLogTail(),
  });
  const pathQuery = useQuery({
    queryKey: ["commandLogPath"],
    queryFn: () => commandLogPath(),
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    if (tailQuery.isLoading) {
      surface.showEmpty(tr("app.loading"));
      return;
    }
    const text = tailQuery.data ?? "";
    if (text.trim() === "") {
      surface.showEmpty(tr("commandLogModal.thereAreNoLogsYet"));
      return;
    }
    surface.showFile(
      { path: "command-log.jsonl", text, encoding: "utf-8", isBinary: false, omitted: false },
      // 1行1レコードの JSON なので json として色付けする（行単位では妥当な JSON）。
      { readOnly: true, languageId: "json" },
    );
    // 末尾（＝直前の操作）が見たいので最終行へ飛ばし、そのまま Ctrl+F が使えるよう
    // フォーカスも当てる。行数はテキストの改行数から求める。
    const lastLine = text.split("\n").length;
    requestAnimationFrame(() => {
      surface.revealLine(lastLine);
      surface.focus();
    });
  }, [tailQuery.data, tailQuery.isLoading]);

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box modal-box-safe flex h-[80vh] w-[72rem] max-w-[95vw] flex-col gap-2">
        <div className="flex shrink-0 items-center gap-2">
          <h3 className="text-base font-semibold">{tr("commandLogModal.operationLogTail")}</h3>
          <span className="flex-1 truncate font-mono text-xs opacity-60">
            {pathQuery.data ?? ""}
          </span>
          {pathQuery.data && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => void copyText(pathQuery.data as string)}
            >
              {tr("browseExplorer.copyPath")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={() => void tailQuery.refetch()}
          >
            {tr("commandLogModal.reload")}
          </button>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("browseSpreadsheetView.close")}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <p className="shrink-0 text-xs opacity-60">
          {tr("commandLogModal.newerEntriesAreAtTheEnd")}
        </p>
        <div ref={containerRef} className="relative min-h-0 min-w-0 flex-1" />
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}

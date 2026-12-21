import { tr } from "../../lib/i18n";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ContentRef } from "../../domain/diff";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { useBrowseFileSource, type BrowseFileSource } from "./browseFileSource";
import { useWorkspaceRoot } from "../../lib/workspaceKind";
import { browseQueryKey } from "./browseFileSource";

/** プレビューは常に作業ツリーの現物を読む。 */
const WORKDIR: ContentRef = { kind: "workdir" };

/**
 * 検索パレット（Ctrl+P / Ctrl+Shift+F）の右側に出す読み取り専用ファイルプレビュー。
 *
 * 両方のパレットで同じものを使う。片方だけに実装すると、片方にだけ機能が付いて
 * じわじわ挙動がズレていく（GitOpsToolbar の前例）ので最初から共通にする。
 *
 * 設計上の注意:
 * - `path` は ↑↓ で動かすたびに変わるので**デバウンスしてから**取得する。
 *   そうしないと候補を流し見しただけで毎回バックエンドを叩く。
 * - Monaco サーフェスはマウント時に 1 度だけ生成して張り替える（毎回作り直すと重い）。
 * - バイナリ/巨大ファイルはプレビューでは踏み込まず短い文言だけ出す
 *   （「それでも開く」の確認は本体のビューア側の責務）。
 *
 * ※ ファイル内容はログに出さない（会社データ保護）。表示のみ。
 */
export function FilePreviewPane({
  path,
  line,
  fileSource,
}: {
  /** プレビュー対象（作業ツリー相対パス）。null で「選択なし」表示。 */
  path: string | null;
  /** 表示後にジャンプしたい行（1 始まり）。検索ヒットのプレビュー用。 */
  line?: number;
  fileSource?: BrowseFileSource;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);
  const repoPath = useWorkspaceRoot();
  const source = useBrowseFileSource(fileSource);

  // ↑↓ で候補を流し見しているあいだは取得しない。
  const debouncedPath = useDebouncedValue(path, 120);
  const debouncedLine = useDebouncedValue(line ?? null, 120);

  const query = useQuery({
    // repoPath 必須（リポジトリに紐づくクエリの不変条件）。
    queryKey: browseQueryKey(["previewFileContent", repoPath, debouncedPath], source),
    queryFn: () => source.fileContent(debouncedPath as string, WORKDIR),
    enabled: Boolean(repoPath && debouncedPath),
  });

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

    if (!debouncedPath) {
      surface.showEmpty(tr("filePreviewPane.selectACandidateToSeeIts"));
      return;
    }
    if (query.isError) {
      surface.showEmpty(tr("filePreviewPane.couldNotLoadPreview"));
      return;
    }
    if (!query.data) {
      surface.showEmpty(tr("app.loading"));
      return;
    }
    if (query.data.isBinary) {
      surface.showEmpty(tr("filePreviewPane.binaryFileNoPreview"));
      return;
    }
    if (query.data.omitted) {
      surface.showEmpty(tr("filePreviewPane.previewSkippedBecauseTheFileIs"));
      return;
    }

    surface.showFile(query.data, { readOnly: true });
    // 検索ヒットのプレビューは該当行を中央に出し、行全体を塗って目で追えるようにする。
    // プレビューはフォーカスを持たないので、カーソルを置くだけでは現在行の表示が出ない。
    // 描画直後は行が確定していないことがあるので次フレームで。
    if (debouncedLine !== null) {
      const target = debouncedLine;
      requestAnimationFrame(() => {
        surface.revealLine(target);
        surface.highlightLine(target);
      });
    } else {
      surface.highlightLine(null);
    }
  }, [debouncedPath, debouncedLine, query.data, query.isError]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-base-300 px-2 py-1 text-[0.7rem]">
        <span className="truncate font-mono opacity-70">{debouncedPath ?? "—"}</span>
        {debouncedLine !== null && debouncedPath && (
          <span className="shrink-0 opacity-50">{tr("filePreviewPane.lineNumber", debouncedLine)}</span>
        )}
      </div>
      <div ref={containerRef} className="relative min-h-0 min-w-0 flex-1" />
    </div>
  );
}

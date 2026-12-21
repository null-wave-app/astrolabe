import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ContentRef, SpreadsheetModel } from "../../domain/diff";
import { breadcrumb } from "../../lib/breadcrumbs";
import { useWorkspaceRoot } from "../../lib/workspaceKind";
import { SpreadsheetViewerBody } from "../diff/SpreadsheetDiffView";
import type { DiffTarget } from "../diff/diffTarget";
import { delimiterForPath, delimitedToSpreadsheetModel, parseDelimited } from "../diff/delimitedText";
import { baseNameOf } from "./browsePaths";
import { ExternalViewerActions } from "./ExternalViewerActions";
import { browseQueryKey, gitBrowseFileSource, SpreadsheetSourceContext, type BrowseFileSource } from "./browseFileSource";

const WORKDIR: ContentRef = { kind: "workdir" };

/**
 * 閲覧モードの単一ファイル・スプレッドシート入口。モデル取得後の描画は
 * SpreadsheetViewerBody を差分Viewerと共用し、browse モードで差分専用機能を塞ぐ。
 *
 * モデル取得経路は SpreadsheetDiffView と同じ 2 系統:
 *  - .xlsx/.xlsm → バックエンド spreadsheetModel（workdir 現物をパース）。
 *  - .csv/.tsv   → fileContent（workdir）本文を delimiter でパースして単一シート化。
 */
export function BrowseSpreadsheetView({
  path,
  fileSource = gitBrowseFileSource,
}: {
  path: string;
  fileSource?: BrowseFileSource;
}) {
  const delimiter = delimiterForPath(path);
  if (delimiter) return <DelimitedBrowseView path={path} delimiterIsTab={delimiter === "\t"} fileSource={fileSource} />;
  return (
    <SpreadsheetSourceContext.Provider value={fileSource}>
      <OoxmlBrowseView path={path} fileSource={fileSource} />
    </SpreadsheetSourceContext.Provider>
  );
}

/**
 * 閲覧側はモデル取得と外部Viewerへのフォールバックだけを担当する。
 * シート・VBA・TSV・グリッドの表示本体は差分Viewerと共用し、browse フラグで
 * 差分専用の絞り込みや変更マーカーを無効化する。
 */
function SpreadsheetBody({
  path,
  model,
  isError,
  onExpand,
}: {
  path: string;
  model: SpreadsheetModel | undefined;
  isError: boolean;
  /** 渡すと右上に「拡大」ボタンを出す（モーダル内では渡さない）。 */
  onExpand?: () => void;
}) {
  if (isError) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-xs text-error">
        {tr("browseSpreadsheetView.couldNotOpenFile")} {path}
      </div>
    );
  }
  if (!model) {
    return <div className="flex flex-1 items-center justify-center p-4 text-xs opacity-70">{tr("app.loading")}</div>;
  }
  if (model.unsupported) {
    return (
      <div className="flex flex-1 items-center justify-center p-4">
        <div className="flex max-w-md flex-col gap-3 rounded-md border border-base-300 p-4 text-xs">
          <p className="opacity-70">{tr("browseSpreadsheetView.thisFileCouldNotBeSafely")}</p>
        </div>
      </div>
    );
  }
  const target: DiffTarget = {
    path,
    originalRef: WORKDIR,
    originalPath: path,
    modifiedRef: WORKDIR,
    modifiedPath: path,
  };
  const result = { data: model, isError: false };

  return (
    <SpreadsheetViewerBody
      target={target}
      original={result}
      modified={result}
      viewerMode="browse"
      onExpand={onExpand}
    />
  );
}

/** .xlsx/.xlsm: バックエンドの OOXML パーサ（作業ツリー現物）。 */
function OoxmlBrowseView({ path, fileSource }: { path: string; fileSource: BrowseFileSource }) {
  const repoPath = useWorkspaceRoot();
  const query = useQuery({
    queryKey: browseQueryKey(["spreadsheetModel", repoPath, path, WORKDIR], fileSource),
    queryFn: ({ signal }) => {
      // Excel の描画は最も重く、webview クラッシュの疑いが濃い経路なので足跡を残す。
      breadcrumb("openSpreadsheet", path);
      return fileSource.spreadsheetModel(path, WORKDIR, signal);
    },
    enabled: Boolean(repoPath && path),
  });
  return <ExpandableSpreadsheet path={path} model={query.data} isError={query.isError} />;
}

/** .csv/.tsv: 本文テキストをフロントでパースして単一シート化。 */
function DelimitedBrowseView({
  path,
  delimiterIsTab,
  fileSource,
}: {
  path: string;
  delimiterIsTab: boolean;
  fileSource: BrowseFileSource;
}) {
  const repoPath = useWorkspaceRoot();
  const query = useQuery({
    // repoPath を含める（リポジトリに紐づくクエリの不変条件）。含めないと別リポジトリの
    // 同じ相対パスが同一キャッシュを共有してしまう。
    queryKey: browseQueryKey(["browseFileContent", repoPath, path], fileSource),
    queryFn: () => fileSource.fileContent(path, WORKDIR),
    enabled: Boolean(repoPath && path),
  });

  const model = useMemo<SpreadsheetModel | undefined>(() => {
    if (!query.data) return undefined;
    const rows = parseDelimited(query.data.text, delimiterIsTab ? "\t" : ",");
    return delimitedToSpreadsheetModel(rows, baseNameOf(path));
  }, [query.data, delimiterIsTab, path]);

  return <ExpandableSpreadsheet path={path} model={model} isError={query.isError} />;
}

/**
 * インライン表示 + 「拡大」モーダル。閲覧ペインは幅が狭く、列が詰まって
 * 表が読みづらいことが多いので、ほぼ全画面で開き直せるようにする。
 * モデルは react-query のキャッシュ越しに共有されるので、モーダルを開いても再取得しない。
 * xlsx/csv の両経路で同じものを使う。
 */
function ExpandableSpreadsheet({
  path,
  model,
  isError,
}: {
  path: string;
  model: SpreadsheetModel | undefined;
  isError: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const repoPath = useWorkspaceRoot();

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  // ファイルを切り替えたら閉じる（別ファイルの表が開いたままにならないように）。
  useEffect(() => {
    setExpanded(false);
  }, [path]);

  return (
    <>
      <SpreadsheetBody
        path={path}
        model={model}
        isError={isError}
        onExpand={() => setExpanded(true)}
      />
      {expanded && (
        <div className="modal modal-open" role="dialog">
          <div className="modal-box modal-box-safe flex h-[92vh] w-[96vw] max-w-none flex-col gap-2">
            <div className="flex shrink-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs opacity-70">{path}</span>
              <ExternalViewerActions key={path} repoPath={repoPath} path={path} compact />
              <button
                type="button"
                className="btn btn-circle btn-xs btn-ghost ml-auto"
                aria-label={tr("browseSpreadsheetView.close")}
                title={tr("browseSpreadsheetView.closeEsc")}
                onClick={() => setExpanded(false)}
              >
                ✕
              </button>
            </div>
            {/* モーダル内では onExpand を渡さない（入れ子で開けてしまうのを防ぐ）。 */}
            <SpreadsheetBody path={path} model={model} isError={isError} />
          </div>
          <div className="modal-backdrop" onClick={() => setExpanded(false)} />
        </div>
      )}
    </>
  );
}

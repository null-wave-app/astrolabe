import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import { useAppStore } from "../../store/app";
import { useWorkspaceRoot } from "../../lib/workspaceKind";
import { LAYOUT_ID_QUICK_OPEN } from "../common/layout";
import { baseNameOf, filterQuickOpen } from "./browsePaths";
import { FilePreviewPane } from "./FilePreviewPane";
import { browseQueryKey, useBrowseFileSource } from "./browseFileSource";

const MAX_RESULTS = 200; // 一覧に出す最大件数（大量ヒット時の描画コスト上限）

const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;
const FILTER_STORAGE_PREFIX = "astrolabe.quickOpenFilters.v2:";

interface SavedQuickOpenFilters {
  query: string;
  include: string;
  exclude: string;
  regex: boolean;
}

const emptyFilters: SavedQuickOpenFilters = { query: "", include: "", exclude: "", regex: false };

function filterStorageKey(repoPath: string): string {
  return `${FILTER_STORAGE_PREFIX}${repoPath}`;
}

function loadFilters(repoPath: string | null): SavedQuickOpenFilters {
  if (!layoutStorage || !repoPath) return emptyFilters;
  try {
    const value = JSON.parse(layoutStorage.getItem(filterStorageKey(repoPath)) ?? "null") as Partial<SavedQuickOpenFilters> | null;
    if (!value) return emptyFilters;
    return {
      query: typeof value.query === "string" ? value.query : "",
      include: typeof value.include === "string" ? value.include : "",
      exclude: typeof value.exclude === "string" ? value.exclude : "",
      regex: typeof value.regex === "boolean" ? value.regex : false,
    };
  } catch {
    return emptyFilters;
  }
}

function saveFilters(repoPath: string | null, value: SavedQuickOpenFilters): void {
  if (!repoPath) return;
  try {
    layoutStorage?.setItem(filterStorageKey(repoPath), JSON.stringify(value));
  } catch {
    // Storage may be unavailable or full. Filtering should keep working in-memory.
  }
}

/**
 * Ctrl+P クイックオープンパレット（VS Code 風）。閲覧モードで開き、リポジトリの
 * ファイル一覧（workspace.listFiles()）を対象に fuzzy 絞り込みして、
 * Enter で選択ファイルをビューアに開く。
 *
 * ファイル一覧は listFiles()（作業ツリーの追跡ファイル + 未追跡ファイル。.gitignore 対象は
 * 除外）を 1 回取得してキャッシュする。まだコミットしていない新規ファイルも候補に入るので、
 * ツリー（browse_list_dir）とほぼ同じ母集団になる。ヒットは MAX_RESULTS 件で頭打ちにする。
 *
 * ※ ファイルパスのみ扱い、ファイル内容はここでは読まない（内容の読み込みはビューア側）。
 */
export function QuickOpenPalette() {
  const open = useAppStore((s) => s.quickOpenOpen);
  const repoPath = useWorkspaceRoot();
  const fileSource = useBrowseFileSource();
  const setQuickOpenOpen = useAppStore((s) => s.setQuickOpenOpen);
  const selectBrowseFile = useAppStore((s) => s.selectBrowseFile);
  const requestViewerFocus = useAppStore((s) => s.requestViewerFocus);
  const layout = useDefaultLayout({
    id: LAYOUT_ID_QUICK_OPEN,
    panelIds: ["list", "preview"],
    storage: layoutStorage,
  });

  const [savedFilters] = useState(() => loadFilters(repoPath));
  const [query, setQuery] = useState(savedFilters.query);
  const [include, setInclude] = useState(savedFilters.include);
  const [exclude, setExclude] = useState(savedFilters.exclude);
  const [regex, setRegex] = useState(savedFilters.regex);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const skipNextFilterSave = useRef(false);

  // ファイル一覧（追跡 + 未追跡）。開いている間だけ取得し、repo が変われば別キャッシュ。
  // リポジトリ切替時は invalidateRepoQueries がこのキーも invalidate する。
  const filesQuery = useQuery({
    queryKey: browseQueryKey(["quickOpenFiles", repoPath], fileSource),
    queryFn: () => fileSource.listFiles(),
    enabled: open && Boolean(repoPath),
  });

  const filtered = useMemo(
    () => filterQuickOpen(filesQuery.data ?? [], { query, include, exclude, regex }, MAX_RESULTS),
    [filesQuery.data, query, include, exclude, regex],
  );
  const results = filtered.matches;
  // regex モードでいずれかの正規表現が不正なとき「無効な正規表現」を出す。
  const invalidRegex =
    filtered.invalidQueryRegex || filtered.invalidIncludeRegex || filtered.invalidExcludeRegex;

  // フィルターは維持したまま、開くたびに選択を先頭へ戻して入力へフォーカスする。
  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    // レイアウト確定後にフォーカス（modal-open 直後）。
    const t = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    const saved = loadFilters(repoPath);
    skipNextFilterSave.current = true;
    setQuery(saved.query);
    setInclude(saved.include);
    setExclude(saved.exclude);
    setRegex(saved.regex);
  }, [repoPath]);

  useEffect(() => {
    if (skipNextFilterSave.current) {
      skipNextFilterSave.current = false;
      return;
    }
    saveFilters(repoPath, { query, include, exclude, regex });
  }, [repoPath, query, include, exclude, regex]);

  // いずれかの検索条件が変われば選択を先頭へ戻す。
  useEffect(() => {
    setActiveIndex(0);
  }, [query, include, exclude, regex]);

  // 選択行が見えるようスクロール追従。
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, results]);

  if (!open) return null;

  const choose = (path: string | undefined) => {
    if (!path) return;
    selectBrowseFile(path);
    setQuickOpenOpen(false);
    // Explorer 側の選択表示は selectBrowseFile が担う。キーボードフォーカスは
    // ビューア（Monaco）へ渡しておく: そうしないと開いた直後の Ctrl+F が効かない。
    requestViewerFocus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(results.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(results[activeIndex]?.path);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setQuickOpenOpen(false);
    }
  };

  return (
    <div className="modal modal-open" role="dialog" aria-label={tr("quickOpenPalette.quickOpen")}>
      {/* キー操作はモーダル全体で受ける。Tab で結果ボタンにフォーカスが移ると、
          ↑↓ がブラウザ既定のスクロールに食われて「選択が動かず画面だけ下がる」状態に
          なっていた。ここで拾って preventDefault すれば、フォーカス位置に関係なく
          常に選択が動く。 */}
      <div className="modal-box flex h-[70vh] w-[64rem] max-w-[94vw] flex-col gap-2 p-3" onKeyDown={onKeyDown}>
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="input input-sm min-w-0 flex-1"
            placeholder={tr("quickOpenPalette.fileNameSpaceMeansAndE")}
            aria-label={tr("quickOpenPalette.findFiles")}
          />
          <label className="flex shrink-0 cursor-pointer items-center gap-1 text-xs">
            <input
              type="checkbox"
              className="checkbox checkbox-xs"
              checked={regex}
              onChange={(event) => setRegex(event.target.checked)}
            />
            {tr("quickOpenPalette.regularExpression")}
          </label>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex min-w-0 items-center gap-2 text-xs">
            <span className="shrink-0 opacity-60">{tr("quickOpenPalette.include")}</span>
            <input
              value={include}
              onChange={(event) => setInclude(event.target.value)}
              className="input input-sm min-w-0 flex-1"
              placeholder={tr("quickOpenPalette.pathExtensionEGSrcTsx")}
              aria-label={tr("quickOpenPalette.pathsOrExtensionsToInclude")}
            />
          </label>
          <label className="flex min-w-0 items-center gap-2 text-xs">
            <span className="shrink-0 opacity-60">{tr("quickOpenPalette.exclude")}</span>
            <input
              value={exclude}
              onChange={(event) => setExclude(event.target.value)}
              className="input input-sm min-w-0 flex-1"
              placeholder={tr("quickOpenPalette.pathExtensionEGTestNode")}
              aria-label={tr("quickOpenPalette.pathsOrExtensionsToExclude")}
            />
          </label>
        </div>

        {invalidRegex && (
          <p className="px-1 text-[0.65rem] text-error">{tr("quickOpenPalette.invalidRegularExpression")}</p>
        )}

        {/* 候補一覧（左）｜ プレビュー（右）。既定 4 割ぶんをプレビューに割り当て、
            分割幅はドラッグで変えられる（localStorage に永続化）。 */}
        <Group
          orientation="horizontal"
          defaultLayout={layout.defaultLayout}
          onLayoutChanged={layout.onLayoutChanged}
          className="min-h-0 flex-1"
        >
          <Panel id="list" defaultSize={60} minSize="160px" className="flex min-h-0 min-w-0 flex-col">
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
          {filesQuery.isLoading ? (
            <p className="px-2 py-1 text-xs opacity-60">{tr("app.loading")}</p>
          ) : results.length === 0 ? (
            <p className="px-2 py-1 text-xs opacity-50">
              {query || include || exclude ? tr("quickOpenPalette.noMatchingFiles") : tr("quickOpenPalette.noTrackedFiles")}
            </p>
          ) : (
            results.map((m, i) => {
              const active = i === activeIndex;
              const base = baseNameOf(m.path);
              const dir = m.path.slice(0, m.path.length - base.length);
              return (
                <button
                  key={m.path}
                  type="button"
                  data-idx={i}
                  className={`flex w-full items-baseline gap-2 rounded px-2 py-1 text-left text-xs ${
                    active ? "row-selected" : "hover:bg-base-content/10"
                  }`}
                  onMouseMove={() => setActiveIndex(i)}
                  onClick={() => choose(m.path)}
                  title={m.path}
                >
                  <span className="shrink-0 font-medium">{base}</span>
                  <span className="min-w-0 flex-1 truncate opacity-60">{dir}</span>
                </button>
              );
            })
          )}
        </div>
          </Panel>
          <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />
          <Panel id="preview" defaultSize={40} minSize="160px" className="flex min-h-0 min-w-0 flex-col">
            <FilePreviewPane path={results[activeIndex]?.path ?? null} fileSource={fileSource} />
          </Panel>
        </Group>

        <div className="flex items-center justify-between px-1 text-[0.65rem] opacity-50">
          <span>{tr("quickOpenPalette.moveEnterOpenEscClose")}</span>
          <span>{results.length}{tr("quickOpenPalette.results")}{results.length >= MAX_RESULTS ? "+" : ""}</span>
        </div>
      </div>
      <div className="modal-backdrop" onClick={() => setQuickOpenOpen(false)} />
    </div>
  );
}

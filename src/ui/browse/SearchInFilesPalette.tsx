import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import type { GrepMatch } from "../../domain/types";
import { breadcrumb } from "../../lib/breadcrumbs";
import { useAppStore } from "../../store/app";
import { useWorkspaceRoot, useWorkspaceKind } from "../../lib/workspaceKind";
import { workspace } from "../../services";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { LAYOUT_ID_SEARCH_IN_FILES } from "../common/layout";
import { FilePreviewPane } from "./FilePreviewPane";
import {
  buildVisibleRows,
  groupHitsByFile,
  splitMatchSegments,
  toggleCollapsedFile,
} from "./searchHits";
import { browseQueryKey, useBrowseFileSource } from "./browseFileSource";
import type { LocalFileSource } from "../../services/localFiles";

const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;

/**
 * ファイル内容検索パレット（Ctrl+Shift+F、VS Code 風）。
 *
 * `git grep` ベースなので追跡ファイル＋未追跡ファイルが対象（.gitignore は常に尊重）。
 * ヒットをクリック/Enter すると閲覧モードでそのファイルを開き、その行へジャンプして
 * ビューアにフォーカスを移す（開いた直後に Monaco の Ctrl+F がそのまま使えるように）。
 *
 * ※ ヒット行の内容はログに出さない（会社データ保護）。記録するのは検索したという事実だけ。
 */
export function SearchInFilesPalette() {
  const open = useAppStore((s) => s.searchInFilesOpen);
  const setOpen = useAppStore((s) => s.setSearchInFilesOpen);
  const openSearchHit = useAppStore((s) => s.openSearchHit);
  const repoPath = useWorkspaceRoot();
  const workspaceKind = useWorkspaceKind();
  const fileSource = useBrowseFileSource();
  const layout = useDefaultLayout({
    id: LAYOUT_ID_SEARCH_IN_FILES,
    panelIds: ["list", "preview"],
    storage: layoutStorage,
  });

  const [pattern, setPattern] = useState("");
  const [pathFilter, setPathFilter] = useState("");
  const [pathExclude, setPathExclude] = useState("");
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  // 折りたたんだファイル。← で畳み、→ で開く。畳むと代表1行だけになるので
  // 「このファイルは違う」と思ったら ↓ で次のファイルへ飛べる。
  const [collapsedFiles, setCollapsedFiles] = useState<ReadonlySet<string>>(new Set());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // 打つたびに git grep を走らせないよう少し待つ（大きいリポジトリでは重い）。
  const debouncedPattern = useDebouncedValue(pattern, 250);
  const debouncedPathFilter = useDebouncedValue(pathFilter, 250);
  const debouncedPathExclude = useDebouncedValue(pathExclude, 250);

  const enabled = open && Boolean(repoPath) && debouncedPattern.trim().length > 0;

  const query = useQuery({
    // repoPath 必須（リポジトリに紐づくクエリの不変条件。queries.invariant.test.ts が検査）。
    queryKey: browseQueryKey([
      "grepInFiles",
      repoPath,
      debouncedPattern,
      debouncedPathFilter,
      debouncedPathExclude,
      regex,
      caseSensitive,
    ], fileSource),
    queryFn: ({ signal }) => {
      breadcrumb("searchInFiles", `regex=${regex} case=${caseSensitive}`);
      if (workspaceKind !== "repo" && "grep" in fileSource) {
        return (fileSource as LocalFileSource).grep(
          {
            pattern: debouncedPattern,
            regex,
            caseSensitive,
            includeUntracked: true,
            pathFilter: debouncedPathFilter.trim() || undefined,
            pathExclude: debouncedPathExclude.trim() || undefined,
          },
          signal,
        );
      }
      return workspace.grep(
        {
          pattern: debouncedPattern,
          regex,
          caseSensitive,
          includeUntracked: true,
          pathFilter: debouncedPathFilter.trim() || undefined,
          pathExclude: debouncedPathExclude.trim() || undefined,
        }, signal);
    },
    enabled,
  });

  const groups = useMemo(
    () => groupHitsByFile(query.data?.matches ?? []),
    [query.data],
  );
  // ↑↓ で辿れる行（折りたたみ反映済み）。
  const flat = useMemo(() => buildVisibleRows(groups, collapsedFiles), [groups, collapsedFiles]);

  // 条件が変わったら選択位置を先頭に戻す。
  useEffect(() => {
    setActiveIndex(0);
  }, [debouncedPattern, debouncedPathFilter, debouncedPathExclude, regex, caseSensitive]);

  // 検索条件が変わったら折りたたみも畳み直さない（別の結果集合なので素直に全展開）。
  useEffect(() => {
    setCollapsedFiles(new Set());
  }, [debouncedPattern, debouncedPathFilter, debouncedPathExclude, regex, caseSensitive]);

  // 条件は残し、開くたびに全選択して次の入力で置き換えられるようにする。
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => clearTimeout(t);
  }, [open]);

  // 選択行を見える位置に保つ。
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-hit-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, flat]);

  if (!open) return null;

  const choose = (hit: GrepMatch | undefined) => {
    if (!hit) return;
    openSearchHit(hit.path, hit.line);
  };

  /** アクティブ行のファイルを畳む/開く。畳んだ後は選択をそのファイルの代表行に保つ。 */
  const setActiveFileCollapsed = (collapse: boolean) => {
    const row = flat[activeIndex];
    if (!row) return;
    const next = toggleCollapsedFile(collapsedFiles, row.path, collapse);
    setCollapsedFiles(next);
    // 畳むと行数が減るので、同じファイルの代表行（＝そのファイルの先頭）に選択を移す。
    // そうしないと選択が別ファイルへずれて、続く ↓ の意味が変わってしまう。
    const nextRows = buildVisibleRows(groups, next);
    const idx = nextRows.findIndex((r) => r.path === row.path);
    if (idx >= 0) setActiveIndex(idx);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(flat.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "ArrowLeft") {
      // ファイルを畳む（このファイルはもういい → 次のファイルへ ↓ で進める）。
      e.preventDefault();
      setActiveFileCollapsed(true);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setActiveFileCollapsed(false);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(flat[activeIndex]?.hit);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div className="modal modal-open" role="dialog">
      <div
        className="modal-box modal-box-safe flex h-[80vh] w-[72rem] max-w-[95vw] flex-col gap-2"
        onKeyDown={onKeyDown}
      >
        <div className="flex shrink-0 items-center justify-between">
          <h3 className="text-base font-semibold">{tr("searchInFilesPalette.searchFileContents")}</h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("browseSpreadsheetView.close")}
            onClick={() => setOpen(false)}
          >
            ✕
          </button>
        </div>

        <input
          ref={inputRef}
          type="text"
          className="input input-sm input-bordered w-full"
          placeholder={tr("searchInFilesPalette.searchText")}
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
        />

        <div className="flex shrink-0 flex-wrap items-center gap-3 text-xs">
          {/* パスは部分一致。空白/カンマで複数指定でき、いずれかに当たれば対象（OR）。
              `*` 等を書けばその glob がそのまま使われる。 */}
          <input
            type="text"
            className="input input-xs input-bordered flex-1"
            placeholder={tr("searchInFilesPalette.includePathsEGUiTs")}
            title={tr("searchInFilesPalette.partialMatchSeparateMultipleTermsWith")}
            value={pathFilter}
            onChange={(e) => setPathFilter(e.target.value)}
          />
          <input
            type="text"
            className="input input-xs input-bordered flex-1"
            placeholder={tr("searchInFilesPalette.excludePathsEGTestNode")}
            title={tr("searchInFilesPalette.excludePartialMatchesSeparatedBySpaces")}
            value={pathExclude}
            onChange={(e) => setPathExclude(e.target.value)}
          />
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              className="checkbox checkbox-xs"
              checked={regex}
              onChange={(e) => setRegex(e.target.checked)}
            />
            {tr("quickOpenPalette.regularExpression")}
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              className="checkbox checkbox-xs"
              checked={caseSensitive}
              onChange={(e) => setCaseSensitive(e.target.checked)}
            />
            {tr("searchInFilesPalette.caseSensitive")}
          </label>
        </div>

        <div className="flex shrink-0 items-center justify-between text-xs opacity-70">
          <span>
            {!enabled
              ? tr("searchInFilesPalette.typeToSearch")
              : query.isFetching
                ? tr("searchInFilesPalette.searching")
                : query.isError
                  ? tr("searchInFilesPalette.searchFailed")
                  : tr("searchInFilesPalette.itemsFiles", flat.length, groups.length)}
          </span>
          {query.data?.truncated && (
            <span className="text-warning">
              {tr("searchInFilesPalette.showingPartialResultsNarrowYourSearch")}
            </span>
          )}
        </div>

        {/* ヒット一覧（左）｜ プレビュー（右）。選択中のヒット行を中央に出す。
            分割幅はドラッグで変更可（localStorage に永続化）。 */}
        <Group
          orientation="horizontal"
          defaultLayout={layout.defaultLayout}
          onLayoutChanged={layout.onLayoutChanged}
          className="min-h-0 flex-1"
        >
          <Panel id="list" defaultSize={60} minSize="200px" className="flex min-h-0 min-w-0 flex-col">
        <div
          ref={listRef}
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto rounded-md border border-base-300 p-1"
        >
          {enabled && !query.isFetching && flat.length === 0 && !query.isError && (
            <p className="px-2 py-1 text-xs opacity-50">{tr("searchInFilesPalette.noMatches")}</p>
          )}
          {/* 描画は flat（折りたたみ反映済みの行列）から行い、パスが変わったところで
              ファイル見出しを挟む。groups を直接回すと折りたたみ時に行数がずれて、
              ↑↓ の index と画面の並びが食い違うため。 */}
          {flat.map((row, idx) => {
            const prev = flat[idx - 1];
            const isNewFile = prev?.path !== row.path;
            const group = groups.find((g) => g.path === row.path);
            const active = idx === activeIndex;
            return (
              <div key={`${row.path}:${row.hit.line}`} className="flex flex-col">
                {isNewFile && (
                  // 展開中は左に強調線＋濃い文字、折りたたみ中は薄く。閉じたことが
                  // 一目で分かるようにする（▸/▾ だけだと気づきにくい）。
                  <div
                    className={`sticky top-0 flex items-center gap-1 truncate px-1.5 py-0.5 font-mono text-[0.7rem] ${
                      row.collapsed
                        ? "border-l-2 border-transparent bg-base-200/60 opacity-60"
                        : "border-l-2 border-primary bg-base-200 font-semibold opacity-100"
                    }`}
                  >
                    <span className="shrink-0 opacity-70">{row.collapsed ? "▸" : "▾"}</span>
                    <span className="truncate">{row.path}</span>
                    <span className="shrink-0 opacity-60">({group?.hits.length ?? 0})</span>
                  </div>
                )}
                {row.collapsed ? (
                  // 折りたたみ中の代表行。→ で開けることを示す。
                  <button
                    type="button"
                    data-hit-index={idx}
                    className={`flex items-center gap-2 rounded px-1.5 py-0.5 text-left text-xs ${
                      active ? "row-selected" : "hover:bg-base-content/10"
                    }`}
                    onMouseMove={() => setActiveIndex(idx)}
                    onClick={() => setActiveFileCollapsed(false)}
                    title={tr("searchInFilesPalette.expand")}
                  >
                    {/* 件数は 1 行上の見出しに (n) として出ているので繰り返さない。 */}
                    <span className="pl-5 opacity-50">{tr("searchInFilesPalette.toExpand")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-hit-index={idx}
                    // ファイル見出しより 1 段下げる（見出しと中身の境界が分かるように）。
                    className={`flex items-start gap-2 rounded py-0.5 pl-5 pr-1.5 text-left text-xs ${
                      active ? "row-selected" : "hover:bg-base-content/10"
                    }`}
                    onMouseMove={() => setActiveIndex(idx)}
                    onClick={() => choose(row.hit)}
                  >
                    <span className="shrink-0 font-mono opacity-50">{row.hit.line}</span>
                    {/* 一致部分を強調する。正規表現モードは JS の RegExp で近似するので
                        （バックエンドは git grep -E）凝った書き方だと位置がずれうるが、
                        解釈できなければ強調なしに落ちて本文は必ず出る。 */}
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {splitMatchSegments(row.hit.text.trim(), debouncedPattern, {
                        regex,
                        caseSensitive,
                      }).map((seg, si) =>
                        seg.hit ? (
                          <mark
                            key={si}
                            className="rounded bg-warning/40 text-base-content"
                          >
                            {seg.text}
                          </mark>
                        ) : (
                          <span key={si}>{seg.text}</span>
                        ),
                      )}
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
          </Panel>
          <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />
          <Panel id="preview" defaultSize={40} minSize="200px" className="flex min-h-0 min-w-0 flex-col">
            <FilePreviewPane
              path={flat[activeIndex]?.path ?? null}
              line={flat[activeIndex]?.hit.line}
              fileSource={fileSource}
            />
          </Panel>
        </Group>

        <p className="shrink-0 text-xs opacity-50">
          {tr("searchInFilesPalette.moveCollapseOrExpandFilesAfter")}
        </p>
      </div>
      <div className="modal-backdrop" onClick={() => setOpen(false)} />
    </div>
  );
}

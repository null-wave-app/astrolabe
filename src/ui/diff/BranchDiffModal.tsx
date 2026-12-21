import { tr } from "../../lib/i18n";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import { workspace } from "../../services";
import type { DiffHunk, DiffLine, DiffSpec, FileDiff } from "../../domain/diff";
import type { Branch } from "../../domain/types";
import { useAppStore } from "../../store/app";
import { useBranchesQuery } from "../hooks/queries";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { filterPathItems } from "../browse/browsePaths";
import { DiffToolbar } from "./DiffToolbar";
import { SearchWithExclude } from "../common/SearchWithExclude";
import { TreeExpandButtons } from "../common/TreeExpandButtons";
import { isExcludedPath } from "../browse/browsePaths";
import { DEFAULT_DIFF_OPTIONS } from "./diffTarget";
import { BranchDiffSurface, buildBranchDiffTarget } from "./BranchDiffSurface";
import { routeDiffPath } from "./diffRouting";
import { DiffSlot } from "../plugins/ViewerSlot";
import { loadComparison, matchesPatch } from "./branchContentSearch";
import { hunkToRows } from "./UnifiedDiffView";
import { buildHighlightRegex, splitHighlight } from "./branchDiffHighlight";
import {
  buildPathTree,
  collectDirPaths,
  countDiffLines,
  type TreeNode,
} from "./branchDiffTree";

const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;
const LAYOUT_ID_BRANCH_DIFF = "gitgui.layout.branchDiff.v1";

/** 各ステータスのアイコン文字。Added/Deleted は +/− で一目で読める。 */
const STATUS_GLYPH: Record<FileDiff["status"], string> = {
  added: "+",
  modified: "●",
  deleted: "−",
  renamed: "R",
  copied: "C",
  binary: "◆",
};

/** R/C/◆ が謎にならないよう、全ステータスに日本語ツールチップを付ける。 */
const STATUS_TOOLTIP: Record<FileDiff["status"], string> = {
  added: tr("fileStatusIcon.newlyAddedFiles"),
  modified: tr("fileStatusIcon.modifiedFiles"),
  deleted: tr("fileStatusIcon.deletedFile"),
  renamed: tr("fileStatusIcon.renamedFilesPathChanged"),
  copied: tr("fileStatusIcon.copiedFiles"),
  binary: tr("fileStatusIcon.binary"),
};

/**
 * ステータスの色。added/deleted は緑/赤で「+/−」を読ませたいが、astrolabe テーマは
 * --color-error を紫に再定義しているため text-success/text-error は意図した緑/赤に
 * ならない（DiffStat と同じ事情）。そこでテーマ非依存の text-green-500/text-red-500 を
 * 明示的に使う。それ以外（modified=青, renamed/copied=secondary, binary=淡色）は
 * テーマ色のままでよい。
 */
function statusColor(status: FileDiff["status"]): string {
  switch (status) {
    case "added":
      return "text-green-500";
    case "deleted":
      return "text-red-500";
    case "renamed":
    case "copied":
      return "text-secondary";
    case "binary":
      return "opacity-60";
    default:
      return "text-info";
  }
}

/**
 * ファイルステータスのアイコン（幅は従来の A/M/D と同じ w-3）。glyph に色を付け、
 * title で日本語ツールチップを出す。file 無し（ツリーのファイルノードで FileDiff が
 * 引けない場合）は幅だけ確保した空セルを描く。
 */
function StatusIcon({ status }: { status?: FileDiff["status"] }) {
  if (!status) return <span className="w-3 shrink-0" />;
  return (
    <span
      className={`w-3 shrink-0 text-center font-mono font-semibold ${statusColor(status)}`}
      title={STATUS_TOOLTIP[status]}
      aria-label={STATUS_TOOLTIP[status]}
    >
      {STATUS_GLYPH[status]}
    </span>
  );
}

/** +追加 / -削除 の小さなバッジ。 */
function DiffStat({ file }: { file: FileDiff }) {
  const { adds, dels } = useMemo(() => countDiffLines(file), [file]);
  if (adds === 0 && dels === 0) return null;
  return (
    <span className="shrink-0 font-mono text-[0.65rem]">
      {/* astrolabe テーマは --color-error を紫に再定義しているため text-error だと赤く見えない。
          diff の増減はテーマ非依存の明示的な緑/赤で出す。 */}
      {adds > 0 && <span className="text-green-500">+{adds}</span>}
      {adds > 0 && dels > 0 && " "}
      {dels > 0 && <span className="text-red-500">-{dels}</span>}
    </span>
  );
}

/**
 * ブランチ選択コンボボックス（依存ゼロ）。plain な text input + 絶対配置の候補 `<ul>`。
 * ブランチ名の**部分一致**（大文字小文字無視・先頭に限らずどこでも）で候補を絞り、
 * ローカル/リモートにグループ分けして表示する。候補クリック（onMouseDown）で確定。
 *
 * 自由入力を受け付けるので、候補に無い**コミットハッシュや任意の ref** もそのまま
 * 比較元/比較先にできる（diff/query は任意 ref を受ける）。確定は 2 経路:
 *   - 候補を onMouseDown でクリック → その名前を確定
 *   - blur（フォーカスアウト）→ 入力欄のテキストをそのまま ref として確定
 * どちらも「入力テキスト = ref」で、候補に無くても拒否しない。
 * value は draft ストアへ書き戻すだけ（比較は走らせない）。
 */
function BranchPicker({
  branches,
  value,
  onChange,
  ariaLabel,
}: {
  branches: Branch[];
  value: string | null;
  onChange: (name: string | null) => void;
  ariaLabel: string;
}) {
  // ドロップダウンの開閉。フォーカス/入力/↑↓で開き、確定/Esc/blur で閉じる。
  const [open, setOpen] = useState(false);
  // 入力中のテキスト（下書き）。外部で value が変わったら（⇄・クリア・確定）追従する。
  const [draft, setDraft] = useState(value ?? "");
  // キーボードでハイライト中の候補インデックス（-1 = なし）。候補配列 candidates を指す。
  const [activeIndex, setActiveIndex] = useState(-1);
  useEffect(() => {
    setDraft(value ?? "");
  }, [value]);

  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  // blur を遅らせて候補の onMouseDown を先に走らせる（CommitSearchModal と同じ手）。
  const blurTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
    },
    [],
  );

  const { local, remotes } = useMemo(() => {
    const q = draft.trim().toLowerCase();
    const hit = (b: Branch) => q === "" || b.name.toLowerCase().includes(q);
    return {
      local: branches.filter((b) => b.kind === "localBranch" && hit(b)),
      remotes: branches.filter((b) => b.kind === "remoteBranch" && hit(b)),
    };
  }, [branches, draft]);

  // 表示順（ローカル→リモート）にフラット化した候補。activeIndex はこの配列を指す。
  const candidates = useMemo(() => [...local, ...remotes], [local, remotes]);
  const show = open && candidates.length > 0;

  // 候補が入れ替わったら（範囲外になったら）ハイライトをリセットする。
  useEffect(() => {
    setActiveIndex((i) => (i >= candidates.length ? -1 : i));
  }, [candidates.length]);

  // ハイライト行をスクロール表示に入れる。
  useEffect(() => {
    if (show && activeIndex >= 0) activeItemRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, show]);

  const pick = (name: string) => {
    setDraft(name);
    onChange(name || null);
    setOpen(false);
    setActiveIndex(-1);
  };

  // 入力テキストをそのまま ref として確定（候補に無いハッシュ等も受ける）。
  const commitDraft = () => {
    onChange(draft.trim() || null);
    setOpen(false);
    setActiveIndex(-1);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (candidates.length === 0) return;
      setOpen(true);
      setActiveIndex((i) => (i + 1) % candidates.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (candidates.length === 0) return;
      setOpen(true);
      setActiveIndex((i) => (i <= 0 ? candidates.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (show && activeIndex >= 0 && activeIndex < candidates.length) {
        pick(candidates[activeIndex].name); // ハイライト中の候補を確定。
      } else {
        commitDraft(); // 何も選ばれていなければ入力テキストを ref として確定。
      }
    } else if (e.key === "Escape") {
      if (open) {
        // ドロップダウンを閉じるだけ。モーダルごと閉じる window 側の Esc に伝播させない。
        // 直前の value に戻して「確定しない」を守る。
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setActiveIndex(-1);
        setDraft(value ?? "");
      }
    }
  };

  const renderItem = (b: Branch, idx: number, suffix: string) => {
    const active = idx === activeIndex;
    return (
      <li key={`${idx}:${b.name}`}>
        <button
          type="button"
          ref={active ? activeItemRef : undefined}
          className={`block w-full truncate text-left font-mono text-xs ${
            active ? "bg-primary/20" : ""
          }`}
          title={b.name}
          onMouseEnter={() => setActiveIndex(idx)}
          onMouseDown={(e) => {
            e.preventDefault();
            pick(b.name);
          }}
        >
          {b.name}
          {suffix}
        </button>
      </li>
    );
  };

  // この欄の値が stash のベース側（stash@{n}^1）のときだけ、右端に説明 ⓘ を出す。
  // ⓘ は紛らわしい `^1` ベースを説明するためのものなので、素の stash@{n} 側には出さない。
  // 欄のすぐ隣に置くことで「どのフィールドの話か」が一目で分かる（遠くのヘッダ ⓘ をやめた）。
  const stashish = /stash@\{\d+\}\^1$/.test(draft.trim());

  return (
    <div className="relative w-full min-w-0">
      <input
        type="text"
        className={`input input-xs input-bordered w-full min-w-0 ${stashish ? "pr-6" : ""}`}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={show}
        aria-autocomplete="list"
        placeholder={tr("branchDiffModal.branchHashRef")}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setOpen(true);
          setActiveIndex(-1); // クエリが変わったらハイライトをリセット。
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        onBlur={() => {
          blurTimer.current = window.setTimeout(() => {
            setOpen(false);
            setActiveIndex(-1);
            const t = draft.trim();
            onChange(t || null);
          }, 120);
        }}
      />
      {/* スタッシュ参照のときだけ、入力欄の右端に説明 ⓘ（インライン SVG＝フォント非依存で
          「？」化しない）。hover で title の説明を出す。入力欄は上で pr-6 して重なりを避ける。 */}
      {stashish && (
        <span
          className="absolute right-1 top-1/2 -translate-y-1/2 cursor-help text-info"
          aria-label={tr("branchDiffModal.aboutTheStashBase")}
          title={tr("branchDiffModal.stashN1TheStateWhen")}
        >
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6.25" />
            <path d="M8 7.25v3.75" strokeLinecap="round" />
            <circle cx="8" cy="4.75" r="0.6" fill="currentColor" stroke="none" />
          </svg>
        </span>
      )}
      {show && (
        <ul className="menu menu-xs absolute left-0 right-0 top-full z-30 mt-1 max-h-64 flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 shadow-lg">
          {local.length > 0 && <li className="menu-title px-2 py-0.5">{tr("branchDiffModal.local")}</li>}
          {local.map((b, i) => renderItem(b, i, b.isHead ? tr("branchDiffModal.current") : ""))}
          {remotes.length > 0 && <li className="menu-title px-2 py-0.5">{tr("terms.remote")}</li>}
          {remotes.map((b, j) => renderItem(b, local.length + j, ""))}
        </ul>
      )}
    </div>
  );
}

/** ファイル行の右クリックメニュー項目（一覧・ツリー共通）。newPath を履歴対象にする。 */
function fileMenuItems(file: FileDiff, onHistory: (path: string) => void): ContextMenuItem[] {
  return [{ label: tr("browseExplorer.historyForThisFile"), onClick: () => onHistory(file.newPath) }];
}

/** 一覧（flat）モードの 1 行（CommitFilesView のファイル行スタイルを踏襲）。 */
function FileRow({
  file,
  active,
  hasResolution,
  onClick,
  onHistory,
}: {
  file: FileDiff;
  active: boolean;
  hasResolution: boolean;
  onClick: () => void;
  onHistory: (path: string) => void;
}) {
  const menu = useContextMenu();
  const label =
    file.oldPath && file.oldPath !== file.newPath ? `${file.oldPath} → ${file.newPath}` : file.newPath;
  return (
    <div
      className={`group flex items-center gap-1.5 py-px pr-2 pl-1.5 text-xs leading-5 ${
        active ? "row-selected font-medium" : "hover:bg-base-content/10"
      }`}
      role="button"
      tabIndex={0}
      title={label}
      onClick={onClick}
      onContextMenu={(e) => menu.open(e, fileMenuItems(file, onHistory))}
    >
      {menu.element}
      <StatusIcon status={file.status} />
      <span className="flex-1 truncate">{label}</span>
      {hasResolution && (
        <span className="shrink-0 text-warning" title={tr("branchDiffModal.diffIncludesConflictResolutionChanges")} aria-label={tr("branchDiffModal.hasConflictResolutionDiff")}>
          ⚠
        </span>
      )}
      <DiffStat file={file} />
    </div>
  );
}

/** Tree モードのノード（再帰）。ディレクトリは展開/折りたたみ、ファイルはクリックで選択。 */
function TreeNodeRow({
  node,
  depth,
  expanded,
  toggleDir,
  fileByPath,
  selectedPath,
  resolutionPaths,
  onSelect,
  onHistory,
}: {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  toggleDir: (path: string) => void;
  fileByPath: Map<string, FileDiff>;
  selectedPath: string | null;
  resolutionPaths: Set<string>;
  onSelect: (path: string) => void;
  onHistory: (path: string) => void;
}) {
  const menu = useContextMenu();
  const pad = { paddingLeft: `${depth * 0.75 + 0.375}rem` };
  if (node.kind === "dir") {
    const isOpen = expanded.has(node.path);
    return (
      <>
        <div
          className="flex items-center gap-1 py-px pr-2 text-xs leading-5 hover:bg-base-content/10"
          style={pad}
          role="button"
          tabIndex={0}
          title={node.path}
          onClick={() => toggleDir(node.path)}
        >
          <span className="w-3 shrink-0 text-center font-mono opacity-60">{isOpen ? "▾" : "▸"}</span>
          <span className="flex-1 truncate opacity-80">{node.name}/</span>
        </div>
        {isOpen &&
          node.children.map((child) => (
            <TreeNodeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              toggleDir={toggleDir}
              fileByPath={fileByPath}
              selectedPath={selectedPath}
              resolutionPaths={resolutionPaths}
              onSelect={onSelect}
              onHistory={onHistory}
            />
          ))}
      </>
    );
  }

  const file = fileByPath.get(node.path);
  const active = selectedPath === node.path;
  return (
    <div
      className={`group flex items-center gap-1.5 py-px pr-2 text-xs leading-5 ${
        active ? "row-selected font-medium" : "hover:bg-base-content/10"
      }`}
      style={pad}
      role="button"
      tabIndex={0}
      title={node.path}
      onClick={() => onSelect(node.path)}
      onContextMenu={file ? (e) => menu.open(e, fileMenuItems(file, onHistory)) : undefined}
    >
      {file && menu.element}
      <StatusIcon status={file?.status} />
      <span className="flex-1 truncate">{node.name}</span>
      {file && resolutionPaths.has(file.newPath) && (
        <span className="shrink-0 text-warning" title={tr("branchDiffModal.diffIncludesConflictResolutionChanges")}>⚠</span>
      )}
      {file && <DiffStat file={file} />}
    </div>
  );
}

/**
 * 「一致ファイル全部」モードで、まだマウントしていないファイルのプレースホルダ高さを
 * hunk の行数から見積もる。マウント前でもスクロールバーの尺が安定し、親スクローラー
 * （branchDiffScrollTop を保持）が正しく機能する。実際にマウントされたら Monaco が
 * autoHeight で実寸に張り替える。上限は autoHeight と同じ 0.7*innerHeight。
 */
function estimateDiffHeight(file: FileDiff): number {
  // 各 hunk = 見出し 1 行 + 差分行。hideUnchangedRegions で畳まれる分もあるので上振れ気味。
  let lines = 0;
  for (const h of file.hunks) lines += h.lines.length + 1;
  const LINE_PX = 19; // fontSize 13 の Monaco 行高の目安。
  const est = Math.max(lines, 3) * LINE_PX + 8;
  const maxPx = Math.round(window.innerHeight * 0.7);
  return Math.min(est, maxPx);
}

/** unified 差分行の gutter 記号と背景（UnifiedDiffView と同じ見た目に合わせる）。 */
function unifiedLineStyle(kind: DiffLine["kind"]): { sign: string; row: string } {
  if (kind === "add") return { sign: "+", row: "bg-success/15" };
  if (kind === "del") return { sign: "-", row: "bg-error/15" };
  return { sign: " ", row: "" };
}

function unifiedHunkHeader(hunk: DiffHunk): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
}

function UnifiedGutterNo({ n }: { n: number | null }) {
  return (
    <span className="inline-block w-10 shrink-0 select-none pr-2 text-right opacity-40">
      {n ?? ""}
    </span>
  );
}

/** 1 行分の内容。re のヒット箇所を <mark> で囲む。re が null ならそのまま出す。 */
function HighlightedLineContent({ text, re }: { text: string; re: RegExp | null }) {
  if (!re) return <span>{text}</span>;
  const segs = splitHighlight(text, re);
  return (
    <span>
      {segs.map((s, i) =>
        s.match ? (
          <mark key={i} className="rounded-[2px] bg-yellow-400 px-[1px] text-black">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </span>
  );
}

/** 変更行(add+del)がこの数を超えたら既定で折りたたむ閾値（DOM 爆発防止）。 */
const UNIFIED_COLLAPSE_THRESHOLD = 300;

/**
 * 「一致ファイル全部」で差分内検索が有効なときの 1 ファイル描画。Monaco ではなく素の
 * unified HTML（UnifiedDiffView と同等）で hunk を描き、検索ヒットを <mark> でハイライト
 * して「どこが引っかかったか」を一目で分かるようにする。可視ファイルだけ mount される
 * （LazyFileDiff の IntersectionObserver）ので、ハイライトのコストは画面内に限定される。
 */
function HighlightedUnifiedDiffView({
  file,
  highlight,
}: {
  file: FileDiff;
  highlight: RegExp | null;
}) {
  const changedLines = useMemo(() => {
    let n = 0;
    for (const h of file.hunks) for (const l of h.lines) if (l.kind !== "context") n++;
    return n;
  }, [file]);
  const [expanded, setExpanded] = useState(false);
  const heavy = changedLines > UNIFIED_COLLAPSE_THRESHOLD;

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
            {unifiedHunkHeader(hunk)}
          </div>
          {hunkToRows(hunk).map((row, ri) => {
            const { sign, row: rowBg } = unifiedLineStyle(row.kind);
            return (
              <div key={ri} className={`flex whitespace-pre ${rowBg}`}>
                <UnifiedGutterNo n={row.oldNo} />
                <UnifiedGutterNo n={row.newNo} />
                <span className="w-4 shrink-0 select-none text-center opacity-60">{sign}</span>
                <HighlightedLineContent text={row.content} re={highlight} />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * 「一致ファイル全部」モードの 1 ファイル分。sticky ヘッダー（パス + DiffStat）＋
 * Monaco 差分（BranchDiffSurface autoHeight）。IntersectionObserver で near-viewport
 * のときだけエディタをマウントし（bounds cost 抑制）、非マウント時は見積もり高さの
 * プレースホルダで場所を確保する。一度実測した高さは覚えておき、スクロールアウトで
 * アンマウントしても同じ尺を保つ（スクロール位置が飛ばない）。
 */
function LazyFileDiff({
  file,
  repoPath,
  originalRefId,
  modifiedRefId,
  spec,
  scrollRootRef,
  highlight,
}: {
  file: FileDiff;
  repoPath: string | null;
  originalRefId: string;
  modifiedRefId: string;
  spec: DiffSpec;
  scrollRootRef: RefObject<HTMLDivElement | null>;
  /**
   * 差分内検索が有効なとき（highlight !== undefined）は Monaco の代わりに
   * unified HTML でヒットをハイライト表示する。null は「ハイライト対象なし」
   * （不正正規表現などで matcher が無い場合）だが、undefined は「検索していない
   * ＝従来どおり Monaco」を意味する。
   */
  highlight?: RegExp | null;
}) {
  const route = routeDiffPath(file.newPath);
  const unified = route === "text" && highlight !== undefined;
  const label =
    file.oldPath && file.oldPath !== file.newPath ? `${file.oldPath} → ${file.newPath}` : file.newPath;

  const blockRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [measured, setMeasured] = useState<number | null>(null);
  const patchQuery = useQuery({
    queryKey: ["branchDiffFile", repoPath, spec.source, spec.options.whitespace, spec.options.ignoreCrAtEol, file.newPath],
    queryFn: ({ signal }) => workspace.diff({ ...spec, path: file.newPath }, signal),
    enabled: visible && route !== "psd" && highlight === undefined && Boolean(repoPath),
  });
  const patchFile = highlight !== undefined ? file : patchQuery.data?.[0] ?? file;

  const estHeight = useMemo(() => estimateDiffHeight(file), [file]);
  const reserved = measured ?? estHeight;

  const target = useMemo(
    () => buildBranchDiffTarget(file, originalRefId, modifiedRefId),
    [file, originalRefId, modifiedRefId],
  );

  // near-viewport（rootMargin 600px）で mount、離れたら unmount。
  useEffect(() => {
    const el = blockRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) setVisible(e.isIntersecting);
      },
      { root: scrollRootRef.current ?? null, rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [scrollRootRef]);

  // マウント中は実寸を測って覚えておく（アンマウント後のプレースホルダ高さに使う）。
  useEffect(() => {
    if (!visible) return;
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setMeasured(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [visible]);

  return (
    <div ref={blockRef} className="flex flex-col border-b border-base-300">
      <div className="sticky top-0 z-10 flex items-center gap-1.5 border-b border-base-300 bg-base-200 px-2 py-0.5 text-xs">
        <StatusIcon status={file.status} />
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
        <DiffStat file={patchFile} />
      </div>
      <div
        ref={bodyRef}
        className="flex min-w-0 flex-col"
        style={
          visible
            ? // マウント直後～初回実測までは見積もりを minHeight で確保して 0 潰れを防ぎ、
              // 実測後は解除して Monaco の実寸（短い差分は短く）に任せる。
              measured == null
              ? { minHeight: estHeight }
              : undefined
            : // 非マウント時は実測（あれば）or 見積もりの高さで場所を確保する。
              { height: reserved }
        }
      >
        {visible ? (
          patchQuery.isLoading ? (
            <div className="px-3 py-1.5 text-xs opacity-50">{tr("branchDiffModal.loadingDiff")}</div>
          ) : unified ? (
            <DiffSlot target={target} autoHeight>
              <HighlightedUnifiedDiffView file={patchFile} highlight={highlight ?? null} />
            </DiffSlot>
          ) : (
            <BranchDiffSurface target={target} autoHeight />
          )
        ) : null}
      </div>
    </div>
  );
}

/**
 * ブランチ差分ビューアー（ブランチ ↔ ブランチ の差分）。
 *
 * 状態はすべて Zustand（store/app.ts の branchDiff* スライス）に持たせてあるため、
 * モーダルを閉じる/バックドロップクリックしても選択・確定結果・選択ファイル・トグルは
 * 一切消えず、再オープンで直前の状態がそのまま復元される。クリアは [クリア] ボタンのみ。
 *
 * 明示トリガー: ブランチのピッカーを変えても diff は走らない（draft を書き換えるだけ）。
 * [比較開始] で初めて draft を branchDiffApplied に確定し、それを key にした useQuery が
 * workspace.diffFiles({ source:{ kind:"range", from:source(比較元), to:target(比較先), mergeBase } })
 * を実行する。左ピッカー(source)=比較元=左(original)、右ピッカー(target)=比較先=右(modified)。
 */
export function BranchDiffModal() {
  const open = useAppStore((s) => s.branchDiffOpen);
  const setOpen = useAppStore((s) => s.setBranchDiffOpen);
  const repoPath = useAppStore((s) => s.repoPath);

  const source = useAppStore((s) => s.branchDiffSource);
  const target = useAppStore((s) => s.branchDiffTarget);
  const applied = useAppStore((s) => s.branchDiffApplied);
  const ignoreWhitespace = useAppStore((s) => s.ignoreWhitespace);
  const mergeBase = useAppStore((s) => s.branchDiffMergeBase);
  const selectedPath = useAppStore((s) => s.branchDiffSelectedPath);
  const listMode = useAppStore((s) => s.branchDiffListMode);
  const editorMode = useAppStore((s) => s.branchDiffEditorMode);
  const fileFilter = useAppStore((s) => s.branchDiffFileFilter);
  const fileExclude = useAppStore((s) => s.branchDiffFileExclude);
  const scrollTop = useAppStore((s) => s.branchDiffScrollTop);

  const setSource = useAppStore((s) => s.setBranchDiffSource);
  const setTarget = useAppStore((s) => s.setBranchDiffTarget);
  const swap = useAppStore((s) => s.swapBranchDiff);
  const setMergeBase = useAppStore((s) => s.setBranchDiffMergeBase);
  const setSelectedPath = useAppStore((s) => s.setBranchDiffSelectedPath);
  const setListMode = useAppStore((s) => s.setBranchDiffListMode);
  const setEditorMode = useAppStore((s) => s.setBranchDiffEditorMode);
  const setFileFilter = useAppStore((s) => s.setBranchDiffFileFilter);
  const setFileExclude = useAppStore((s) => s.setBranchDiffFileExclude);
  const setScrollTop = useAppStore((s) => s.setBranchDiffScrollTop);
  const applyBranchDiff = useAppStore((s) => s.applyBranchDiff);
  const clearBranchDiff = useAppStore((s) => s.clearBranchDiff);
  const openFileHistory = useAppStore((s) => s.openFileHistory);

  const splitLayout = useDefaultLayout({
    id: LAYOUT_ID_BRANCH_DIFF,
    panelIds: ["files", "diff"],
    storage: layoutStorage,
  });

  // 差分内コンテンツ検索（パス部分一致とは別軸）。永続化不要なのでローカル状態。
  const [contentSearch, setContentSearch] = useState("");
  const [contentRegex, setContentRegex] = useState(false);
  useEffect(() => {
    // 内容検索は一時的なローカル状態。Repoを変えた際に別Repoへ持ち越さない。
    setContentSearch("");
    setContentRegex(false);
  }, [repoPath]);

  const branchesQuery = useBranchesQuery();
  const branches = useMemo(() => branchesQuery.data ?? [], [branchesQuery.data]);

  // 差分内検索のマッチャ。空なら null（フィルタ無効）。正規表現モードで不正な式は
  // invalid=true を返し、クラッシュさせずにパスの絞り込みだけを適用する。
  const contentMatch = useMemo((): {
    matcher: ((s: string) => boolean) | null;
    invalid: boolean;
  } => {
    const term = contentSearch;
    if (!term.trim()) return { matcher: null, invalid: false };
    if (contentRegex) {
      try {
        const re = new RegExp(term, "i");
        return { matcher: (s) => re.test(s), invalid: false };
      } catch {
        return { matcher: null, invalid: true };
      }
    }
    const lower = term.toLowerCase();
    return { matcher: (s) => s.toLowerCase().includes(lower), invalid: false };
  }, [contentSearch, contentRegex]);

  const contentActive = contentMatch.matcher !== null;
  // 確定済み比較（branchDiffApplied）を key にした diff。ピッカー変更では走らず、[比較開始]でのみ変わる。
  const diffOptions = {
    ...DEFAULT_DIFF_OPTIONS,
    whitespace: ignoreWhitespace ? ("trim" as const) : ("none" as const),
  };
  const diffQuery = useQuery({
    queryKey: ["branchDiff", repoPath, applied?.source, applied?.target, applied?.mergeBase, diffOptions.whitespace, contentActive],
    queryFn: ({ signal }) =>
      loadComparison(workspace, {
        // from=source(比較元/左/base), to=target(比較先/右/compare)。
        // mergeBase=true → base...compare（分岐点からの差分）, false → base..compare（最新）。
        source: {
          kind: "range",
          from: applied!.source,
          to: applied!.target,
          mergeBase: applied!.mergeBase,
        },
        options: diffOptions,
      }, contentActive, signal),
    gcTime: contentActive ? 0 : undefined,
    enabled: Boolean(open && repoPath && applied),
  });

  const remergePathsQuery = useQuery({
    queryKey: ["remergeDiffPaths", repoPath, applied?.remergeCommit],
    queryFn: () => workspace.remergeDiffPaths(applied!.remergeCommit!),
    enabled: Boolean(repoPath && applied?.remergeCommit),
  });
  const remergePaths = useMemo(() => new Set(remergePathsQuery.data ?? []), [remergePathsQuery.data]);
  const [resolutionOnly, setResolutionOnly] = useState(false);
  useEffect(() => {
    if (!applied?.remergeCommit) setResolutionOnly(false);
  }, [applied?.remergeCommit]);

  // 「分岐点」時の original 基準となる merge-base コミットを解決する。
  // branchDiffApplied を key にするので [比較開始] 後にのみ走る。mergeBase=false（最新）では走らせない。
  const mergeBaseQuery = useQuery({
    queryKey: ["mergeBase", repoPath, applied?.source, applied?.target],
    queryFn: () => workspace.mergeBase(applied!.source, applied!.target),
    enabled: Boolean(repoPath && applied?.mergeBase === true),
  });

  // Monaco の original(左/base) 側 ref id。
  //  - 最新(mergeBase=false): base ブランチ tip（= applied.source の名前）。
  //  - 分岐点(mergeBase=true): merge-base コミットの SHA。解決前/無関係履歴(null)なら base tip にフォールバック。
  // modified(右/compare) 側は常に compare ブランチ tip（= applied.target）。
  const originalRefId = applied
    ? applied.mergeBase
      ? (mergeBaseQuery.data ?? applied.source)
      : applied.source
    : null;
  const modifiedRefId = applied?.target ?? null;

  const files = useMemo(() => diffQuery.data ?? [], [diffQuery.data]);

  // ファイル検索（パス部分一致）＋差分内検索（hunk 行の content）で絞り込んだファイル群。
  // 一覧・ツリー・「一致ファイル全部」で共有する。両方かかっている場合は AND（積集合）。
  // 検索中だけ本文を取得し、検索語を変えても同じ差分を再利用する。
  const filteredFiles = useMemo(() => {
    let result = filterPathItems(files, fileFilter);
    if (fileExclude.trim()) result = result.filter((f) => !isExcludedPath(f.newPath, fileExclude));
    const matcher = contentMatch.matcher;
    if (matcher) result = result.filter((file) => matchesPatch(file, matcher));
    if (resolutionOnly) result = result.filter((f) => remergePaths.has(f.newPath));
    // 不正な正規表現のときは content フィルタを適用せず前段（パス絞り込み）の結果を保つ。
    return result;
  }, [files, fileFilter, fileExclude, contentMatch, resolutionOnly, remergePaths]);

  // 「N ファイル一致」表示用。差分内検索が有効なときのみ出す。
  const searchPending = contentActive && diffQuery.isLoading;

  // 差分内のヒットをハイライトするための global RegExp。フィルタ用 contentMatch とは別に
  // 全ヒット走査（global）が要るので分けて構築する。不正正規表現は null（ハイライトなし）。
  const highlightRegex = useMemo(
    () => buildHighlightRegex(contentSearch, contentRegex),
    [contentSearch, contentRegex],
  );

  const fileByPath = useMemo(() => {
    const m = new Map<string, FileDiff>();
    for (const f of filteredFiles) m.set(f.newPath, f);
    return m;
  }, [filteredFiles]);

  const tree = useMemo(
    () => buildPathTree(filteredFiles.map((f) => f.newPath)),
    [filteredFiles],
  );

  // ツリーの展開状態はローカル（永続化不要）。既定は全展開。ファイルセットが変わったら全展開に戻す。
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  useEffect(() => {
    setExpandedDirs(new Set(collectDirPaths(tree)));
  }, [tree]);

  const toggleDir = (path: string) =>
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  // 絞り込み後の一覧から選ぶ。検索で隠れた古い選択を右ペインに残さない。
  const selectedFile = selectedPath
    ? filteredFiles.find((f) => f.newPath === selectedPath)
    : undefined;
  const selectedTarget =
    selectedFile && originalRefId && modifiedRefId
      ? buildBranchDiffTarget(selectedFile, originalRefId, modifiedRefId)
      : null;

  // 「一致ファイル全部」差分スクローラー。scrollTop をストアに保存し、再オープンで復元する。
  const diffScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollRestoredRef = useRef(false);
  // モーダルを閉じたら次回オープン時に 1 回だけ復元し直せるようフラグを戻す。
  useEffect(() => {
    if (!open) scrollRestoredRef.current = false;
  }, [open]);
  // コンテナがマウントされ、かつ内容が描画済みになったタイミングで scrollTop を復元する
  // （1 オープンにつき 1 回だけ）。allMatching 以外ではコンテナが無いので復元対象外。
  useLayoutEffect(() => {
    if (editorMode !== "allMatching") {
      scrollRestoredRef.current = false;
      return;
    }
    const el = diffScrollRef.current;
    if (!el || scrollRestoredRef.current) return;
    el.scrollTop = scrollTop;
    scrollRestoredRef.current = true;
  });

  // Escape で閉じる（開いている間のみ）。閉じても状態は消えない。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const canRun = Boolean(source && target && source !== target);
  const toolbarTitle =
    editorMode === "allMatching"
      ? (diffQuery.isLoading || diffQuery.isError ? undefined : tr("branchDiffModal.matchingFiles", filteredFiles.length))
      : selectedFile?.newPath;

  const mergeBaseBtn = (on: boolean, label: string, title: string) => (
    <button
      type="button"
      aria-pressed={mergeBase === on}
      title={title}
      className={`join-item btn btn-xs ${
        mergeBase === on ? "btn-primary" : "btn-ghost border border-base-300"
      }`}
      onClick={() => setMergeBase(on)}
    >
      {label}
    </button>
  );

  return (
    <div className="modal modal-open items-start" role="dialog">
      {/* 上寄せ(items-start)＋mt-[2.5rem]：タイトルバーの下と下端に約0.5rem ずつの細い余白。 */}
      <div className="modal-box relative flex mt-[2.5rem] h-[calc(100vh-3rem)] max-h-[calc(100vh-3rem)] w-[95vw] max-w-[95vw] flex-col overflow-hidden p-0">
        {/* 行A: ブランチ選択と比較トリガー */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-base-300 px-2 py-1 pr-12 text-xs">
          {/* ピッカーは min-w-0 で縮められるようにし、長いブランチ名は select 内で truncate
              させる（行を押し広げない）。⇄・比較開始・クリアは shrink-0 で常に押せる位置を保つ。 */}
          <div className="w-[12rem] min-w-0 shrink-0">
            <BranchPicker
              branches={branches}
              value={source}
              onChange={setSource}
              ariaLabel={tr("branchDiffModal.comparisonSourceBranchSource")}
            />
          </div>
          <button
            type="button"
            className="btn btn-xs btn-ghost shrink-0 border border-base-300"
            title={tr("branchDiffModal.swapSourceAndTarget")}
            aria-label={tr("branchDiffModal.swap")}
            onClick={swap}
          >
            ⇄
          </button>
          <div className="w-[12rem] min-w-0 shrink-0">
            <BranchPicker
              branches={branches}
              value={target}
              onChange={setTarget}
              ariaLabel={tr("branchDiffModal.comparisonTargetBranchTarget")}
            />
          </div>

          <button
            type="button"
            className="btn btn-xs btn-primary shrink-0"
            disabled={!canRun}
            title={
              canRun
                ? tr("branchDiffModal.calculateDiffForSelectedBranch")
                : tr("branchDiffModal.chooseDifferentSourceAndTargetBranches")
            }
            onClick={applyBranchDiff}
          >
            {tr("branchDiffModal.startComparison")}
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost shrink-0 border border-base-300"
            title={tr("branchDiffModal.clearAllSelectionsAndComparisonResults")}
            onClick={clearBranchDiff}
          >
            {tr("branchDiffModal.clear")}
          </button>

          {/* 比較の起点（draft。次の[比較開始]で反映）。3-dot/2-dot の専門語は出さず平易な言葉にする。 */}
          <div className="flex shrink-0 items-center gap-1 text-xs">
            <span className="opacity-70">{tr("branchDiffModal.fromComparisonSource")}</span>
            <div
              className="join"
              title={tr("branchDiffModal.forkPointShowOnlyChangesMade")}
            >
              {mergeBaseBtn(
                true,
                tr("branchDiffModal.mergeBase"),
                tr("branchDiffModal.showOnlyChangesMadeByThis"),
              )}
              {mergeBaseBtn(false, tr("branchDiffModal.latest"), tr("branchDiffModal.compareDirectlyAgainstTheCurrentTip"))}
            </div>
            <span className="opacity-70">{tr("branchDiffModal.compareWith")}</span>
          </div>

          {applied && (
            <span className="truncate opacity-60" title={`${applied.source} … ${applied.target}`}>
              {applied.source} → {applied.target}
            </span>
          )}
          <button
            type="button"
            className="btn btn-circle btn-xs btn-neutral absolute right-2 top-1 shrink-0"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            onClick={() => setOpen(false)}
          >
            ✕
          </button>
        </div>

        {/* 行B: 差分ツールバー（差分/全文・空白無視・Inline/Side-by-side）。 */}
        <DiffToolbar title={toolbarTitle} />

        {/* 本体: 左=ファイル一覧 / 右=エディタ領域 */}
        <Group
          orientation="horizontal"
          defaultLayout={splitLayout.defaultLayout}
          onLayoutChanged={splitLayout.onLayoutChanged}
          className="min-h-0 flex-1"
        >
          {/* 左カラム */}
          <Panel id="files" defaultSize="28%" minSize="180px" className="flex min-h-0 min-w-0 flex-col">
            {/* ファイル検索（部分一致） */}
            <div className="shrink-0 border-b border-base-300 px-2 py-1">
              <SearchWithExclude
                query={fileFilter}
                onQueryChange={setFileFilter}
                exclude={fileExclude}
                onExcludeChange={setFileExclude}
                placeholder={tr("branchDiffModal.filterFiles")}
                excludePlaceholder={tr("stagingView.excludeEGTestSnap")}
                ariaLabel={tr("branchDiffModal.filterFiles")}
              />
            </div>

            {/* Tree / 一覧 トグル + 全展開/全折りたたみ */}
            <div className="flex shrink-0 items-center gap-1 border-b border-base-300 px-2 py-1 text-xs">
              <div className="join">
                <button
                  type="button"
                  aria-pressed={listMode === "tree"}
                  className={`join-item btn btn-xs ${
                    listMode === "tree" ? "btn-primary" : "btn-ghost border border-base-300"
                  }`}
                  onClick={() => setListMode("tree")}
                >
                  {tr("files.tree")}
                </button>
                <button
                  type="button"
                  aria-pressed={listMode === "flat"}
                  className={`join-item btn btn-xs ${
                    listMode === "flat" ? "btn-primary" : "btn-ghost border border-base-300"
                  }`}
                  onClick={() => setListMode("flat")}
                >
                  {tr("stagingView.list")}
                </button>
              </div>
              {applied?.remergeCommit && (
                <label className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-[0.7rem] text-warning">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-xs"
                    checked={resolutionOnly}
                    disabled={remergePathsQuery.isLoading || remergePaths.size === 0}
                    onChange={(e) => setResolutionOnly(e.target.checked)}
                  />
                  {tr("branchDiffModal.conflictResolutionsOnly")}
                  {!remergePathsQuery.isLoading && <span>({remergePaths.size})</span>}
                </label>
              )}
              {listMode === "tree" && (
                <div className="ml-auto flex items-center">
                  <TreeExpandButtons
                    label={tr("branchDiffModal.diff")}
                    disabled={tree.length === 0}
                    onCollapseAll={() => setExpandedDirs(new Set())}
                    onExpandAll={() => setExpandedDirs(new Set(collectDirPaths(tree)))}
                  />
                </div>
              )}
            </div>

            {/* ファイル一覧本体 */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {!applied ? (
                <p className="px-2 py-2 text-xs opacity-60">
                  {tr("branchDiffModal.selectABranchAndPressStart")}
                </p>
              ) : diffQuery.isLoading ? (
                <p className="px-2 py-2 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>
              ) : diffQuery.isError ? (
                <p className="px-2 py-2 text-xs text-error">{tr("fileHistoryModal.failedToRetrieveDiff")}</p>
              ) : filteredFiles.length === 0 ? (
                <p className="px-2 py-2 text-xs opacity-60">
                  {fileFilter || fileExclude || contentActive ? tr("quickOpenPalette.noMatchingFiles") : tr("branchDiffModal.noDifferences")}
                </p>
              ) : listMode === "flat" ? (
                filteredFiles.map((f) => (
                  <FileRow
                    key={f.newPath}
                    file={f}
                    active={selectedPath === f.newPath}
                    hasResolution={remergePaths.has(f.newPath)}
                    onClick={() => setSelectedPath(f.newPath)}
                    onHistory={openFileHistory}
                  />
                ))
              ) : (
                tree.map((node) => (
                  <TreeNodeRow
                    key={node.path}
                    node={node}
                    depth={0}
                    expanded={expandedDirs}
                    toggleDir={toggleDir}
                    fileByPath={fileByPath}
                    selectedPath={selectedPath}
                    resolutionPaths={remergePaths}
                    onSelect={setSelectedPath}
                    onHistory={openFileHistory}
                  />
                ))
              )}
            </div>
          </Panel>

          <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

          {/* 右カラム: エディタ領域 */}
          <Panel id="diff" defaultSize="72%" minSize="260px" className="flex min-h-0 min-w-0 flex-col">
            {/* 選択ファイルのみ / 一致ファイル全部 トグル */}
            <div className="flex shrink-0 items-center gap-1 border-b border-base-300 px-2 py-1 text-xs">
              <div className="join">
                <button
                  type="button"
                  aria-pressed={editorMode === "selected"}
                  className={`join-item btn btn-xs ${
                    editorMode === "selected" ? "btn-primary" : "btn-ghost border border-base-300"
                  }`}
                  onClick={() => setEditorMode("selected")}
                >
                  {tr("branchDiffModal.selectedFilesOnly")}
                </button>
                <button
                  type="button"
                  aria-pressed={editorMode === "allMatching"}
                  className={`join-item btn btn-xs ${
                    editorMode === "allMatching" ? "btn-primary" : "btn-ghost border border-base-300"
                  }`}
                  onClick={() => setEditorMode("allMatching")}
                >
                  {tr("branchDiffModal.allMatchingFiles")}
                </button>
              </div>

              {/* 差分内コンテンツ検索: hunk 行に term を含むファイルだけに絞る（パス絞り込みと AND）。
                  正規表現トグル付き。不正な正規表現は入力枠を赤くし、フィルタは前の結果を保つ。 */}
              <label
                className={`input input-xs input-bordered ml-1 flex min-w-0 flex-1 items-center gap-1 !ps-2 !pe-2 ${
                  contentMatch.invalid ? "input-error" : ""
                }`}
                title={tr("branchDiffModal.showFilesWithThisTextIn")}
              >
                <span className="shrink-0 text-[0.7rem] opacity-60">🔍</span>
                <input
                  type="text"
                  className="grow px-0"
                  title={tr("branchDiffModal.searchGitTextDiffsIncludingSurrounding")}
                  placeholder={tr("branchDiffModal.searchInDiff")}
                  aria-label={tr("branchDiffModal.searchInDiff")}
                  value={contentSearch}
                  onChange={(e) => setContentSearch(e.target.value)}
                />
                {contentSearch && (
                  <button
                    type="button"
                    className="shrink-0 opacity-60 hover:opacity-100"
                    aria-label={tr("branchDiffModal.clear")}
                    onClick={() => setContentSearch("")}
                  >
                    ✕
                  </button>
                )}
              </label>
              <button
                type="button"
                aria-pressed={contentRegex}
                title={tr("branchDiffModal.useCaseInsensitiveJavascriptRegex")}
                className={`btn btn-xs shrink-0 font-mono ${
                  contentRegex ? "btn-primary" : "btn-ghost border border-base-300"
                }`}
                onClick={() => setContentRegex((v) => !v)}
              >
                .*
              </button>
              {contentActive && applied && !diffQuery.isError && (
                <span className="shrink-0 whitespace-nowrap opacity-60">
                  {searchPending ? tr("searchInFilesPalette.searching") : tr("branchDiffModal.filesMatched", filteredFiles.length)}
                </span>
              )}
              {contentMatch.invalid && (
                <span className="shrink-0 whitespace-nowrap text-error" title={tr("branchDiffModal.invalidRegularExpression")}>
                  {tr("quickOpenPalette.invalidRegularExpression")}
                </span>
              )}
            </div>

            {!applied ? (
              <div className="flex flex-1 items-center justify-center text-sm opacity-60">
                {tr("branchDiffModal.startAComparisonToSeeDifferences")}
              </div>
            ) : contentActive && (searchPending || diffQuery.isError || !filteredFiles.length) ? (
              <div role="status" className="flex flex-1 items-center justify-center text-sm opacity-60">
                {diffQuery.isError ? tr("fileHistoryModal.failedToRetrieveDiff") : searchPending ? tr("searchInFilesPalette.searching") : tr("quickOpenPalette.noMatchingFiles")}
              </div>
            ) : editorMode === "selected" ? (
              selectedTarget ? (
                <BranchDiffSurface target={selectedTarget} />
              ) : (
                <div className="flex flex-1 items-center justify-center text-sm opacity-60">
                  {tr("branchDiffModal.selectAFileFromTheList")}
                </div>
              )
            ) : filteredFiles.length === 0 || !originalRefId || !modifiedRefId ? (
              <div className="flex flex-1 items-center justify-center text-sm opacity-60">
                {tr("branchDiffModal.thereAreNoFilesToDisplay")}
              </div>
            ) : (
              // 「一致ファイル全部」= 各ファイルを Monaco 差分（autoHeight）で縦積み。
              // 全ブロックがこの単一スクローラーに直接並び、各 Monaco は autoHeight で
              // content 高さぴったり（短い差分は短く）＋端で wheel を親に解放するので、
              // 上から下まで連続してスクロールできる。near-viewport のファイルだけ
              // IntersectionObserver で lazy-mount し、それ以外は見積もり高さで場所を確保する。
              <div
                ref={diffScrollRef}
                className="min-h-0 flex-1 overflow-y-auto"
                onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
              >
                {filteredFiles.map((f) => (
                  <LazyFileDiff
                    key={f.newPath}
                    file={f}
                    repoPath={repoPath}
                    originalRefId={originalRefId}
                    modifiedRefId={modifiedRefId}
                    spec={{
                      source: {
                        kind: "range",
                        from: applied.source,
                        to: applied.target,
                        mergeBase: applied.mergeBase,
                      },
                      options: diffOptions,
                    }}
                    scrollRootRef={diffScrollRef}
                    // 検索が有効なときだけ unified HTML でヒットをハイライト。
                    // 非検索時は undefined を渡し、従来どおり Monaco で描く。
                    highlight={contentActive ? highlightRegex : undefined}
                  />
                ))}
              </div>
            )}
          </Panel>
        </Group>
      </div>
      {/* バックドロップクリックで閉じる（状態は保持）。 */}
      <div className="modal-backdrop" onClick={() => setOpen(false)} />
    </div>
  );
}

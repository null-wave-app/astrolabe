import { tr } from "../../lib/i18n";
import { focusWorkspaceScope } from "../hooks/useWorkspaceFocus";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { SwimlaneLayoutEngine } from "../../graph/engine";
import type { GraphLayout, GraphRow } from "../../graph/layout";
import type { Commit, CommitId, RefBadge, RefKind } from "../../domain/types";
import { formatCommitDateTime, shortId } from "../../lib/commit";
import { copyText } from "../../lib/clipboard";
import { workspace } from "../../services";
import {
  clampGraphWidth,
  DEFAULT_VISIBLE_LANES,
  getCommitColumnOrder,
  getCommitColumnVisibility,
  getCommitColumnWidths,
  getGraphGutterWidth,
  MAX_COLUMN_WIDTH_PX,
  MAX_GRAPH_WIDTH_PX,
  MAX_MESSAGE_COLUMN_WIDTH_PX,
  MIN_COLUMN_WIDTH_PX,
  MIN_GRAPH_WIDTH_PX,
  MIN_MESSAGE_COLUMN_WIDTH_PX,
  moveColumn,
  setCommitColumnOrder,
  setCommitColumnVisibility,
  setCommitColumnWidths,
  setGraphGutterWidth,
  type CommitColumnId,
  type CommitColumnVisibility,
  type CommitColumnWidths,
} from "../../lib/commitColumns";
import { useAppStore, type RefFilterMode } from "../../store/app";
import {
  invalidateRepoQueries,
  useBranchesQuery,
  useCommitCountQuery,
  useLogQuery,
  useStatusQuery,
} from "../hooks/queries";
import { useGitErrorHandler } from "../hooks/useGitError";
import { useGraphScale } from "../../lib/graphScale";
import { useRemPx } from "../hooks/useRemPx";
import { GitOpsToolbar } from "../common/GitOpsToolbar";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { NameInputDialog } from "../common/NameInputDialog";
import { CommitSearchModal } from "./CommitSearchModal";
import { GraphCanvas, type GraphCanvasHandle } from "./GraphCanvas";
import { laneColor } from "./laneColors";
import {
  EMPTY_COMMIT_SEARCH_INPUT,
  hasActiveCommitSearch,
  toCommitSearchFilters,
  type CommitSearchInput,
} from "../../lib/commitSearch";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { useColumnResize } from "./useColumnResize";
import { useTerm } from "../hooks/useTerm";

/** グラフ行の右クリックメニューから開く名前入力ダイアログの対象。 */
type NameDialogState = { kind: "branch" | "tag"; commitId: CommitId } | null;

// 表示ブランチ（refs フィルタ）。値は不変、表示はスコープの小さい順の平易な日本語。
const REF_FILTER_OPTIONS: { value: RefFilterMode; label: string }[] = [
  { value: "head", label: tr("stagingView.currentBranch") },
  { value: "local", label: tr("branchDiffModal.local") },
  { value: "all", label: tr("browseView.all") },
];

const ROW_HEIGHT_REM = 1.6;
const LANE_WIDTH_REM = 1.05;
const NODE_RADIUS_REM = 0.26;

const REF_BADGE_CLASS: Record<RefKind, string> = {
  localBranch: "badge-primary",
  remoteBranch: "badge-secondary",
  tag: "badge-warning",
  head: "badge-accent",
};

function RefBadgePill({ badge }: { badge: RefBadge }) {
  return (
    <span className={`badge badge-xs ${REF_BADGE_CLASS[badge.kind]}`}>{badge.name}</span>
  );
}

/**
 * reveal（ブランチクリック等の「グラフで表示」）が失敗したときの単純な通知ダイアログ
 * （OK ボタン 1 つだけ）。破壊的操作の確認ではないので、共有 ConfirmDialog（2 ボタン）
 * ではなくここに軽量なローカル実装を置く（RefSidebar が local ConfirmDialog を持つのと
 * 同じ理由）。
 */
function AlertDialog({
  title,
  message,
  onDismiss,
}: {
  title: string;
  message: string;
  onDismiss: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-96 max-w-[92vw] flex-col gap-3">
        <h3 className="text-base font-semibold">{title}</h3>
        <p className="whitespace-pre-wrap text-sm">{message}</p>
        <div className="mt-2 flex justify-end">
          <button type="button" className="btn btn-sm btn-primary" onClick={onDismiss}>
            OK
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={onDismiss} />
    </div>
  );
}

/** 選択は強め（左アクセントバー + 塗り、.row-selected は inset box-shadow 実装なので
 * border と違ってレイアウト幅を消費せず、選択/非選択でテキスト位置がずれない）、
 * hover は控えめ（薄い背景のみ）。 */
const graphRowClass = (selected: boolean, unpushed = false) =>
  // min-w-full ではなく w-full だと、行の内容(ガター + 表示列幅の合計)がパネル幅を
  // 超えたときに横スクロールで隠れた分の背景/選択ハイライトが描かれない。ここは
  // 「パネルより狭ければ全幅まで広げる、パネルより広ければ内容幅まで伸びて横スクロール
  // を発生させる」の両方が要る（幅は auto の shrink-to-fit + min-width:100% で実現）。
  // 未 push は sky の淡い地で示す（差分の緑/赤・選択の primary とは別系統。テーマ error 紫回避）。
  `absolute left-0 top-0 flex min-w-full items-center gap-2 border-b border-base-300/40 px-2 text-sm ${
    selected ? "row-selected font-medium" : unpushed ? "bg-sky-500/10 hover:bg-sky-500/20" : "hover:bg-base-content/10"
  }`;

/** 列ヘッダー右端の細いドラッグハンドル。h-full なのでヘッダー行の高さぶんだけ効く
 * （SourceTree などと同じく「ヘッダーの境界をドラッグ」で統一）。 */
function ColumnResizeHandle({ onPointerDown }: { onPointerDown: (e: React.PointerEvent) => void }) {
  return (
    <div
      data-resize-handle=""
      className="absolute -right-1 top-0 z-20 h-full w-2 cursor-col-resize select-none hover:bg-primary/50"
      onPointerDown={onPointerDown}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

/** 中段: コミットグラフ。先頭に WIP 合成行を持ち、以降が SwimlaneLayoutEngine の
 * 出力を react-virtual で仮想化した実履歴。左に canvas ガター。
 *
 * 列モデル: Graph（ガター、常に左端固定・並び替え対象外） / Hash・Message・Author・Date
 * （表示順は columnOrder として commitColumns.ts に永続化・ヘッダーのドラッグで並び替え可能）。
 * 4 列とも固定幅・ドラッグリサイズ可能（Message は常時表示なので表示トグルは無いが、
 * 幅は他列と同じ仕組みで持つ）。Hash・Author・Date は右クリックメニューで表示トグル可能。
 * 行合計幅（ガター + 表示列の幅合計）がパネル幅を超えたら、コミット一覧領域を横スクロール
 * させる。ヘッダーはスクロール領域の外にあるため、行の横スクロールに合わせて transform で
 * 追従させる（下の scrollLeftPx 参照）。canvas ガターは sticky top-0（left は付けない）に
 * することで、縦は画面上端に固定されたまま横スクロールには追従する。 */
export interface CommitGraphPanelProps {
  /** 指定された場合、store の refFilterMode の代わりにこの refs を使って log/count
   * クエリを行う（＝「このブランチの履歴を見る」モーダル用。BranchHistoryModal 参照）。
   * override モードでは表示ブランチ <select> はそのブランチに固定なので意味を持たない
   * （かえって混乱を招く）ため非表示にし、拡大ボタン（メインのグラフ拡大モーダルを開く
   * もの）も、既にモーダル内にいるこのケースでは不要なので合わせて隠す。検索バーは
   * 「このブランチ内を調べる」用途にそのまま使えるので残す。 */
  refsOverride?: string[];
}

export function CommitGraphPanel({ refsOverride }: CommitGraphPanelProps = {}) {
  const historyRootRef = useRef<HTMLDivElement>(null);
  const repoPath = useAppStore((s) => s.repoPath);
  const qc = useQueryClient();
  const onGitError = useGitErrorHandler();
  const graphSelection = useAppStore((s) => s.graphSelection);
  const graphRevealNonce = useAppStore((s) => s.graphRevealNonce);
  const graphRevealTarget = useAppStore((s) => s.graphRevealTarget);
  const selectCommit = useAppStore((s) => s.selectCommit);
  const revealCommit = useAppStore((s) => s.revealCommit);
  const selectWip = useAppStore((s) => s.selectWip);
  const refFilterMode = useAppStore((s) => s.refFilterMode);
  const setRefFilterMode = useAppStore((s) => s.setRefFilterMode);
  const setGraphModalOpen = useAppStore((s) => s.setGraphModalOpen);
  const openBranchDiff = useAppStore((s) => s.openBranchDiff);
  const setBranchDiffMergeBase = useAppStore((s) => s.setBranchDiffMergeBase);
  const isOverride = refsOverride !== undefined;
  // 用語エンジン（用語設定: やさしい/Git用語/カスタム）。コミット右クリックメニューの
  // reset/revert/cherry-pick/detached checkout ラベルはここから解決する（lib/terms.ts）。
  const { t } = useTerm();

  // 未 push コミット（どのリモートにも到達していない local コミット id 群）。
  // push/commit/fetch/pull 後は invalidateRepoQueries に含めた ["unpushedCommits"] で再取得。
  const unpushedQuery = useQuery({
    queryKey: ["unpushedCommits", repoPath],
    queryFn: () => workspace.unpushedCommits(),
    enabled: repoPath != null,
  });
  // O(1) 参照用の Set。id 配列が変わった時だけ作り直す。
  const unpushedSet = useMemo(
    () => new Set(unpushedQuery.data ?? []),
    [unpushedQuery.data],
  );

  // コミット検索: グラフパネルのローカル state のみで完結させる（store/app.ts は
  // 同時編集中の別 agent がいるため触れない。lib/commitSearch.ts 参照）。
  //
  // 入力（ドラフト）はここが所有し、🔍 検索モーダルはそれを編集するだけ。モーダルの
  // 開閉では state を捨てないので、閉じても条件は残り、再オープンで前回条件と結果が
  // そのまま復元される（要件: 背景クリックで閉じても条件を消さない）。
  //
  // ドラフトを 300ms デバウンスしてから正規化し（toCommitSearchFilters）、その結果を
  // useLogQuery に渡して query key に含める（＝フィルタが変わるとページングがリセット
  // されて再フェッチされる）。モーダルで打鍵中も、背後のグラフが 300ms 後に追従する。
  const [searchInput, setSearchInput] = useState<CommitSearchInput>(EMPTY_COMMIT_SEARCH_INPUT);
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const debouncedSearchInput = useDebouncedValue(searchInput, 300);
  const searchFilters = useMemo(
    () => toCommitSearchFilters(debouncedSearchInput),
    [debouncedSearchInput],
  );
  const isSearchActive = hasActiveCommitSearch(searchFilters);

  const logQuery = useLogQuery(searchFilters, refsOverride);
  const commits = useMemo(() => logQuery.data ?? [], [logQuery.data]);
  // item 4: 表示中の refs に対する総コミット数。isSuccess でのみ分子/分母表示に切り替え、
  // 未取得/エラー時は読み込み済み件数のみへ静かにフォールバックする（下の表示部参照）。
  // 注意: このクエリはコミット検索（grep/author/path）を考慮しない「絞り込み前」の
  // 総数なので、検索中は分母として出さない（isSearchActive の分岐、下の表示部参照）。
  const commitCountQuery = useCommitCountQuery(refsOverride);
  // コミット右クリック「チェックアウト >」の「'<branch>' でチェックアウト」項目を
  // 出すため、ローカルブランチの tip 位置（target SHA）を知る必要がある。log の
  // decoration（commit.refs）は log.decorate 設定・git バージョン・override/フィルタ
  // 表示に左右され取りこぼしうるので、for-each-ref 由来で decoration に依存しない
  // ブランチ一覧（useBranchesQuery）を併用して確実に検出する（buildCommitMenuItems 参照）。
  const branchesQuery = useBranchesQuery();
  const statusQuery = useStatusQuery();
  const status = statusQuery.data;
  const wipChangeCount =
    (status?.staged.length ?? 0) +
    (status?.unstaged.length ?? 0) +
    (status?.conflicted.length ?? 0);

  // グラフの見た目（密度）設定: 設定モーダルの「グラフの見た目」で変更されると
  // gitgui:graph-scale-changed イベント経由でここも再レンダーされ、レーン幅・
  // ノード半径が即座に反映される（行の高さは可読性のため対象外。graphScale.ts 参照）。
  const graphScale = useGraphScale();
  const rowHeightPx = useRemPx(ROW_HEIGHT_REM);
  const laneWidthPx = useRemPx(LANE_WIDTH_REM * graphScale);
  const nodeRadiusPx = useRemPx(NODE_RADIUS_REM * graphScale);
  const gutterPaddingPx = useRemPx(0.5);

  // ページング（item 1）: commits は「今まで読み込んだ全ページを連結した配列」。
  // ページが増えるたびに毎回 compute() で全件再計算すると大規模リポジトリで
  // 無駄が大きいので、engine.extend() で末尾に増えた分だけ増分計算する。
  // 「末尾に安全に継ぎ足せる」と判定できるのは、直前に computed/extended した
  // 配列の末尾コミット id が今回の配列の同じ位置にもまだ存在する場合のみ
  // （repo 切り替え・ref フィルタ変更・再フェッチによる中身の変化を compute
  // 側にフォールバックさせるための simple な連続性チェック）。それ以外
  // （リポジトリ切り替え直後で件数が減った、履歴の中身が変わった等）は
  // compute() で安全に全再計算する。engine インスタンス自身が producedRowCount
  // を覚えているため、extend() 側でも prev との食い違いを検知してリセットする
  // 二重の安全策になっている。
  const engineRef = useRef(new SwimlaneLayoutEngine());
  const prevLayoutRef = useRef<GraphLayout | null>(null);
  const prevCommitsRef = useRef<Commit[]>([]);

  const layout = useMemo(() => {
    const engine = engineRef.current;
    const prevCommits = prevCommitsRef.current;
    const prevLayout = prevLayoutRef.current;

    const canExtend =
      prevLayout !== null &&
      prevCommits.length > 0 &&
      commits.length > prevCommits.length &&
      commits[prevCommits.length - 1]?.id === prevCommits[prevCommits.length - 1]?.id;

    const result = canExtend
      ? engine.extend(
          prevLayout!,
          commits.slice(prevCommits.length).map((c) => ({ id: c.id, parents: c.parents })),
        )
      : engine.compute(commits.map((c) => ({ id: c.id, parents: c.parents })));

    prevLayoutRef.current = result;
    prevCommitsRef.current = commits;
    return result;
  }, [commits]);

  // ── item 3: グラフガター幅は laneCount 追従ではなく「既定は数レーン分・
  // 右端ドラッグでリサイズ・localStorage に永続化」の SourceTree 風モデル。
  // 永続化された値が無ければ、その時点の laneWidthPx から既定（DEFAULT_VISIBLE_LANES
  // 本ぶん）を計算する（px 定数は持たない）。
  const [graphWidthOverridePx, setGraphWidthOverridePx] = useState<number | null>(() =>
    getGraphGutterWidth(),
  );
  const defaultGutterWidthPx = DEFAULT_VISIBLE_LANES * laneWidthPx + gutterPaddingPx * 2;
  const gutterWidthPx = clampGraphWidth(graphWidthOverridePx ?? defaultGutterWidthPx);

  const graphResizeStart = useColumnResize(
    () => gutterWidthPx,
    (w) => setGraphWidthOverridePx(w),
    (w) => setGraphWidthOverridePx(setGraphGutterWidth(w)),
    MIN_GRAPH_WIDTH_PX,
    MAX_GRAPH_WIDTH_PX,
  );

  // ── item 4: Hash / Message / Author / Date 列の幅・表示可否。Message も他列と
  // 同じく固定幅・ドラッグリサイズ可能（表示トグルだけは持たない＝常時表示）。
  const [columnWidths, setColumnWidths] = useState<CommitColumnWidths>(() =>
    getCommitColumnWidths(),
  );
  const [columnVisibility, setColumnVisibility] = useState<CommitColumnVisibility>(() =>
    getCommitColumnVisibility(),
  );

  const hashResizeStart = useColumnResize(
    () => columnWidths.hash,
    (w) => setColumnWidths((cw) => ({ ...cw, hash: w })),
    (w) => setColumnWidths((cw) => setCommitColumnWidths({ ...cw, hash: w })),
    MIN_COLUMN_WIDTH_PX,
    MAX_COLUMN_WIDTH_PX,
  );
  const messageResizeStart = useColumnResize(
    () => columnWidths.message,
    (w) => setColumnWidths((cw) => ({ ...cw, message: w })),
    (w) => setColumnWidths((cw) => setCommitColumnWidths({ ...cw, message: w })),
    MIN_MESSAGE_COLUMN_WIDTH_PX,
    MAX_MESSAGE_COLUMN_WIDTH_PX,
  );
  const authorResizeStart = useColumnResize(
    () => columnWidths.author,
    (w) => setColumnWidths((cw) => ({ ...cw, author: w })),
    (w) => setColumnWidths((cw) => setCommitColumnWidths({ ...cw, author: w })),
    MIN_COLUMN_WIDTH_PX,
    MAX_COLUMN_WIDTH_PX,
  );
  const dateResizeStart = useColumnResize(
    () => columnWidths.date,
    (w) => setColumnWidths((cw) => ({ ...cw, date: w })),
    (w) => setColumnWidths((cw) => setCommitColumnWidths({ ...cw, date: w })),
    MIN_COLUMN_WIDTH_PX,
    MAX_COLUMN_WIDTH_PX,
  );

  const toggleColumnVisibility = useCallback((id: keyof CommitColumnVisibility) => {
    setColumnVisibility((prev) => setCommitColumnVisibility({ ...prev, [id]: !prev[id] }));
  }, []);

  const { open: openColumnMenu, element: columnMenuElement } = useContextMenu();
  const columnMenuItems: ContextMenuItem[] = [
    { label: tr("commitGraphPanel.hash", columnVisibility.hash ? "✓ " : ""), onClick: () => toggleColumnVisibility("hash") },
    { label: tr("commitGraphPanel.author", columnVisibility.author ? "✓ " : ""), onClick: () => toggleColumnVisibility("author") },
    { label: tr("commitGraphPanel.dateTime", columnVisibility.date ? "✓ " : ""), onClick: () => toggleColumnVisibility("date") },
  ];

  // ── コミット右クリックメニュー（グラフ行、§7）──
  // チェックアウト/reset はサブメニュー（ContextMenu の children）で具体的な操作を
  // 選ばせてから、実行内容を平易な日本語で説明する確認ダイアログ（はい/いいえ）を
  // 必ず挟む（モードはサブメニューの時点で既に確定しているため、確認ダイアログ側に
  // プルダウンは持たせない）。revert/cherry-pick も同様に確認を挟む。
  // ブランチ/タグ作成だけは元々の NameInputDialog（名前を入力すれば即実行、追加の
  // 確認は不要）のまま。全操作は現在のブランチ/HEAD に影響するため、成功したら
  // invalidateRepoQueries で一括再検証する。失敗（例: dirty tree で checkoutCommit/
  // resetTo が uncommittedChangesBlockSwitch を返す）は useGitErrorHandler 経由で
  // 既存の GitError バナーにそのまま出す（サイドバーの switch 衝突ダイアログはここでは
  // 再利用しない — 対象がブランチ切替限定のフローのため）。
  const checkoutCommitMutation = useMutation({
    mutationFn: (id: CommitId) => workspace.checkoutCommit(id),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError: onGitError,
  });
  // ローカルブランチ tip での右クリック「'<branch>' でチェックアウト」用。detached
  // ではなく通常の switchBranch（RefSidebar のブランチクリックと同じ経路）。dirty tree
  // による uncommittedChangesBlockSwitch は onGitError 経由のバナーで表示すれば十分
  // （サイドバーの衝突ダイアログは switch 専用フローのためここでは再利用しない、上のコメント参照）。
  const switchBranchMutation = useMutation({
    mutationFn: (name: string) => workspace.switchBranch(name),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError: onGitError,
  });
  const createBranchAtMutation = useMutation({
    mutationFn: ({ name, from }: { name: string; from: CommitId }) => workspace.createBranch(name, from),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      setNameDialog(null);
    },
    onError: onGitError,
  });
  const resetToMutation = useMutation({
    mutationFn: ({ commit, mode }: { commit: CommitId; mode: "soft" | "mixed" | "hard" }) =>
      workspace.resetTo(commit, mode),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError: onGitError,
  });
  const revertCommitMutation = useMutation({
    mutationFn: (id: CommitId) => workspace.revertCommit(id),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError: onGitError,
  });
  const cherryPickMutation = useMutation({
    mutationFn: (id: CommitId) => workspace.cherryPick(id),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError: onGitError,
  });
  const createTagAtMutation = useMutation({
    mutationFn: ({ name, target }: { name: string; target: CommitId }) => workspace.createTag(name, target),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      setNameDialog(null);
    },
    onError: onGitError,
  });

  const [nameDialog, setNameDialog] = useState<NameDialogState>(null);
  // サブメニューで具体アクションを選んだ後の「実行してよいか」確認ダイアログ。
  // クリックした時点でアクション（mutate 呼び出し）は確定しているので、確認後は
  // そのまま実行してダイアログを閉じる（成功/失敗はバナー側で扱う）。
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    danger?: boolean;
    confirmLabel?: string;
    onConfirm: () => void;
  } | null>(null);

  const { open: openCommitMenu, element: commitMenuElement } = useContextMenu();

  const buildCommitMenuItems = useCallback(
    (commit: Commit): ContextMenuItem[] => {
      const shortSha = shortId(commit.id);
      // このコミットが tip になっているローカルブランチ（複数あり得る）。それぞれに
      // 「'<branch>' でチェックアウト」を出す — 毎回「新規ブランチ」を作らずとも
      // 既存ブランチへ普通に checkout できるようにするショートカット（通常の
      // switchBranch、detached にはしない）。
      //
      // 検出元は 2 系統を統合する: (1) log の decoration（commit.refs の localBranch）、
      // (2) ブランチ一覧（branchesQuery）で target がこのコミットのローカルブランチ。
      // (1) だけだと log.decorate 設定や override/フィルタ表示で decoration が
      // 付かないケースで tip なのに名前付き項目が出ない不具合になるため、
      // for-each-ref 由来で確実に SHA を持つ (2) を併用して取りこぼしを防ぐ。
      const branches = branchesQuery.data ?? [];
      const localBranchNames = Array.from(
        new Set([
          ...commit.refs.filter((ref) => ref.kind === "localBranch").map((ref) => ref.name),
          ...branches
            .filter((b) => b.kind === "localBranch" && b.target === commit.id)
            .map((b) => b.name),
        ]),
      );
      return [
        {
          label: tr("commitGraphPanel.checkout"),
          children: [
            ...localBranchNames.map((name) => ({
              label: tr("commitGraphPanel.checkOutAs", name),
              onClick: () => switchBranchMutation.mutate(name),
            })),
            {
              label: t("commit.checkout.detached").label,
              description: t("commit.checkout.detached").description,
              onClick: () =>
                setConfirmAction({
                  title: t("commit.checkout.detached").label,
                  description: tr("commitGraphPanel.showInDetachedHeadStateIt", shortSha),
                  onConfirm: () => checkoutCommitMutation.mutate(commit.id),
                }),
            },
            {
              label: tr("commitGraphPanel.newBranchHere"),
              onClick: () => setNameDialog({ kind: "branch", commitId: commit.id }),
            },
          ],
        },
        {
          label: tr("commitGraphPanel.resetToHere"),
          children: [
            {
              label: t("commit.reset.soft").label,
              description: t("commit.reset.soft").description,
              onClick: () =>
                setConfirmAction({
                  title: t("commit.reset.soft").label,
                  description: tr("commitGraphPanel.undoOnlyTheCommitAndReturn", shortSha),
                  onConfirm: () => resetToMutation.mutate({ commit: commit.id, mode: "soft" }),
                }),
            },
            {
              label: t("commit.reset.mixed").label,
              description: t("commit.reset.mixed").description,
              onClick: () =>
                setConfirmAction({
                  title: t("commit.reset.mixed").label,
                  description: tr("commitGraphPanel.undoTheCommitAndUnstageChanges", shortSha),
                  onConfirm: () => resetToMutation.mutate({ commit: commit.id, mode: "mixed" }),
                }),
            },
            {
              label: t("commit.reset.hard").label,
              description: t("commit.reset.hard").description,
              danger: true,
              onClick: () =>
                setConfirmAction({
                  title: tr("commitGraphPanel.cannotBeUndone", t("commit.reset.hard").label),
                  description: tr("commitGraphPanel.returnToAndDiscardAllUncommitted", shortSha),
                  danger: true,
                  confirmLabel: t("commit.reset.hard").label,
                  onConfirm: () => resetToMutation.mutate({ commit: commit.id, mode: "hard" }),
                }),
            },
          ],
        },
        // マージコミット（parents.length >= 2）限定: 過去の PR/MR 差分を、その merge
        // commit の 2 つの親（parents[0]=取り込み先の直前の状態, parents[1]=取り込まれた
        // 側の tip）から 3-dot（merge-base 基準）で再現する。BranchDiffModal を
        // source=parents[0] / target=parents[1] / mergeBase=true で開けば、当時の
        // PR diff（分岐点から見て取り込まれた変更だけ）と同じものが出る。octopus
        // merge（親 3 つ以上）は最初の 2 親のみを使う簡略扱い。
        ...(commit.parents.length >= 2
          ? [
              { label: "", separator: true } as ContextMenuItem,
              {
                label: tr("commitGraphPanel.viewMergeRequestDiff"),
                onClick: () => {
                  const [base, head] = commit.parents;
                  setBranchDiffMergeBase(true);
                  openBranchDiff({ source: base, target: head, remergeCommit: commit.id, run: true });
                },
              } as ContextMenuItem,
            ]
          : []),
        { label: "", separator: true },
        {
          label: t("commit.revert").label,
          description: t("commit.revert").description,
          onClick: () =>
            setConfirmAction({
              title: t("commit.revert").label,
              description: tr("commitGraphPanel.createANewCommitThatReverses", shortSha),
              onConfirm: () => revertCommitMutation.mutate(commit.id),
            }),
        },
        {
          label: t("commit.cherryPick").label,
          description: t("commit.cherryPick").description,
          onClick: () =>
            setConfirmAction({
              title: t("commit.cherryPick").label,
              description: tr("commitGraphPanel.applyTheChangesFromToThe", shortSha),
              onConfirm: () => cherryPickMutation.mutate(commit.id),
            }),
        },
        { label: "", separator: true },
        {
          label: tr("commitGraphPanel.tagHere"),
          onClick: () => setNameDialog({ kind: "tag", commitId: commit.id }),
        },
        { label: "", separator: true },
        {
          label: tr("fileHistoryModal.copySha"),
          children: [
            { label: tr("commitGraphPanel.full"), onClick: () => void copyText(commit.id) },
            { label: tr("commitGraphPanel.shortForm"), onClick: () => void copyText(shortSha) },
          ],
        },
      ];
    },
    [
      checkoutCommitMutation,
      switchBranchMutation,
      resetToMutation,
      revertCommitMutation,
      cherryPickMutation,
      branchesQuery.data,
      openBranchDiff,
      setBranchDiffMergeBase,
      t,
    ],
  );

  // ── item 3 (D&D reorder): Hash / Message / Author / Date の表示順。Graph ガターは
  // 対象外（常に左端固定）。アプリ内ポインター操作:
  // ドラッグ中の列 id を dragState に持ち、dragover 中はカーソルが対象ヘッダーの
  // 左半分/右半分どちらにいるかで「前に挿入/後に挿入」を決めてプレビュー表示、
  // drop で commitColumns.ts の moveColumn（純粋関数）を適用して確定・永続化する。
  const [columnOrder, setColumnOrder] = useState<CommitColumnId[]>(() => getCommitColumnOrder());
  const [dragState, setDragState] = useState<{
    draggedId: CommitColumnId;
    overId: CommitColumnId | null;
    side: "before" | "after";
  } | null>(null);

  const handleColumnDragStart = useCallback((id: CommitColumnId) => {
    setDragState({ draggedId: id, overId: null, side: "before" });
  }, []);
  const handleColumnDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>, id: CommitColumnId) => {
      e.preventDefault();
      // ⚠️ currentTarget は同期的に読む。setState の updater は React がイベント処理後に
      //   呼ぶため、その中で e.currentTarget を触ると null 化済みで
      //   "Cannot read properties of null (reading 'getBoundingClientRect')" で落ちる。
      const el = e.currentTarget;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const side: "before" | "after" = e.clientX - rect.left < rect.width / 2 ? "before" : "after";
      setDragState((prev) => {
        if (!prev || prev.draggedId === id) return prev;
        if (prev.overId === id && prev.side === side) return prev;
        return { ...prev, overId: id, side };
      });
    },
    [],
  );
  const handleColumnDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>, id: CommitColumnId) => {
      e.preventDefault();
      setDragState((prev) => {
        if (prev) {
          setColumnOrder(setCommitColumnOrder(moveColumn(columnOrder, prev.draggedId, id, prev.side)));
        }
        return null;
      });
    },
    [columnOrder],
  );
  const handleColumnDragEnd = useCallback(() => setDragState(null), []);

  const columnDragProps = useCallback(
    (id: CommitColumnId) => ({
      "data-reorder": "column",
      "data-reorder-target": "column",
      draggable: false,
      onDragStart: () => handleColumnDragStart(id),
      onDragOver: (e: React.DragEvent<HTMLDivElement>) => handleColumnDragOver(e, id),
      onDrop: (e: React.DragEvent<HTMLDivElement>) => handleColumnDrop(e, id),
      onDragEnd: handleColumnDragEnd,
    }),
    [handleColumnDragStart, handleColumnDragOver, handleColumnDrop, handleColumnDragEnd],
  );

  /** ドラッグ中の列は半透明に、ドロップ先には挿入位置を示す縦線をプレビュー表示する。 */
  const columnDragClassName = useCallback(
    (id: CommitColumnId) => {
      if (!dragState) return "";
      const parts: string[] = [];
      if (dragState.draggedId === id) parts.push("opacity-40");
      if (dragState.overId === id) {
        parts.push(dragState.side === "before" ? "border-l-2 border-l-primary" : "border-r-2 border-r-primary");
      }
      return parts.join(" ");
    },
    [dragState],
  );

  const COLUMN_LABELS: Record<CommitColumnId, string> = {
    hash: tr("commitInfoDisplay.hash"),
    message: tr("commitInfoDisplay.message"),
    author: tr("commitGraphPanel.creator"),
    date: tr("commitInfoDisplay.dateAndTime"),
  };
  const COLUMN_RESIZE_STARTS: Record<CommitColumnId, (e: React.PointerEvent) => void> = {
    hash: hashResizeStart,
    message: messageResizeStart,
    author: authorResizeStart,
    date: dateResizeStart,
  };

  /** ヘッダーセル 1 列分。4 列とも同じ形（固定幅 + リサイズハンドル + ドラッグ並び替え）。
   * Message だけ表示トグルが無い（常時表示）ので、visibility チェックはそれ以外の列にのみ適用する。 */
  const renderColumnHeader = useCallback(
    (id: CommitColumnId) => {
      if (id !== "message" && !columnVisibility[id]) return null;
      return (
        <div
          key={id}
          className={`relative flex h-full shrink-0 cursor-grab items-center ${columnDragClassName(id)}`}
          style={{ width: columnWidths[id] }}
          {...columnDragProps(id)}
        >
          {COLUMN_LABELS[id]}
          <ColumnResizeHandle onPointerDown={COLUMN_RESIZE_STARTS[id]} />
        </div>
      );
    },
    [columnVisibility, columnWidths, columnDragProps, columnDragClassName, COLUMN_LABELS, COLUMN_RESIZE_STARTS],
  );

  /** WIP 行のセル 1 列分。 */
  const renderWipCell = useCallback(
    (id: CommitColumnId) => {
      if (id === "message") {
        return (
          <span
            key="message"
            className="flex shrink-0 items-center gap-1.5 overflow-hidden"
            style={{ width: columnWidths.message }}
          >
            <span className="min-w-0 flex-1 truncate italic opacity-90">{tr("commitGraphPanel.uncommittedWip")}</span>
            {wipChangeCount > 0 && (
              <span className="badge badge-xs badge-neutral shrink-0">{wipChangeCount}</span>
            )}
          </span>
        );
      }
      if (!columnVisibility[id]) return null;
      if (id === "hash") {
        return (
          <span
            key="hash"
            className="shrink-0 truncate font-mono text-xs italic opacity-60"
            style={{ width: columnWidths.hash }}
          >
            WIP
          </span>
        );
      }
      return <span key={id} className="shrink-0" style={{ width: columnWidths[id] }} />;
    },
    [columnVisibility, columnWidths, wipChangeCount],
  );

  /** 実コミット行のセル 1 列分。row は canvas の色付けに使う lane color 用。 */
  const renderCommitCell = useCallback(
    (id: CommitColumnId, commit: Commit, row: GraphRow, unpushed: boolean) => {
      if (id === "message") {
        return (
          <span
            key="message"
            className="flex shrink-0 items-center gap-1.5 overflow-hidden"
            style={{ width: columnWidths.message }}
          >
            {/* 未 push の小さな印（sky）。列表示設定に依らず message は常に出るので確実に見える。 */}
            {unpushed && (
              <span
                className="shrink-0 font-bold leading-none text-sky-500"
                title={tr("commitGraphPanel.unpushedLocalOnlyNotReachedBy")}
                aria-label={tr("commitGraphPanel.notPushed")}
              >
                ↑
              </span>
            )}
            <span className="min-w-0 flex-1 truncate">{commit.summary}</span>
            {commit.refs.map((ref) => (
              <RefBadgePill key={`${ref.kind}:${ref.name}`} badge={ref} />
            ))}
          </span>
        );
      }
      if (!columnVisibility[id]) return null;
      if (id === "hash") {
        return (
          <span
            key="hash"
            className="shrink-0 truncate font-mono text-xs opacity-70"
            style={{ width: columnWidths.hash, color: laneColor(row.color) }}
          >
            {shortId(commit.id)}
          </span>
        );
      }
      if (id === "author") {
        return (
          <span
            key="author"
            className="shrink-0 truncate text-xs opacity-60"
            style={{ width: columnWidths.author }}
          >
            {commit.author.name}
          </span>
        );
      }
      return (
        <span
          key="date"
          className="shrink-0 truncate text-xs opacity-60"
          style={{ width: columnWidths.date }}
        >
          {formatCommitDateTime(commit.author)}
        </span>
      );
    },
    [columnVisibility, columnWidths],
  );

  // 先頭に WIP 行を 1 つ足す。virtual index 0 = WIP、1.. = layout.rows[index-1]。
  const WIP_ROWS = 1;
  const totalRows = layout.rows.length + WIP_ROWS;
  const headLane = layout.rows[0]?.lane ?? null;

  // ── バグ#1 対策: scrollRef を state 駆動のコールバック ref にする ──
  // 冷起動時、repoPath はバックエンドへの非同期問い合わせ (currentRepoQuery) が解決する
  // までは null。その間 CommitGraphPanel は「リポジトリを開いてください」側の分岐を
  // 描画するため、このスクロール要素自体がまだ DOM に存在しない。以前はここを
  // 素の useRef + 空配列 deps の useEffect で測っていたため、その最初の実行時点では
  // el が null → 早期 return し、ResizeObserver は二度とセットアップされなかった
  // （deps=[] は「マウント時に一度だけ」なので、後で repoPath が非 null になり
  // このスクロール要素が初めて現れても再実行されない）。centerView を切り替えると
  // CommitGraphPanel 自体がアンマウント/再マウントされるため、その時には repoPath が
  // 既に埋まっており正しく計測できる ＝「切り替えると直る」という報告と一致する。
  // 修正: state を ref として使い、要素が実際に attach された瞬間（コールバック ref
  // の呼び出し）に effect を発火させる。加えて useLayoutEffect でペイント前に同期
  // 測定し、rowVirtualizer.measure() も呼んで仮想化側のキャッシュも揃える。
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState(0);
  // 行の合計幅(ガター + 表示列幅の合計)がパネル幅を超えると scrollEl が横スクロール
  // 可能になる。ヘッダーはこの scrollEl の外(兄弟要素)にあるので、自前ではスクロール
  // せず、scrollEl の scrollLeft を state に反映してヘッダー側を transform で追従させる
  // （下の JSX 参照）。
  const [scrollLeftPx, setScrollLeftPx] = useState(0);

  // ── canvas をスクロールと同一フレームで再描画する ──
  // 以前は canvas の再描画を scrollOffset state（rowVirtualizer 経由、React の
  // 再レンダーで初めて反映される）に委ねていたため、行 DOM（CSS transform +
  // ブラウザのネイティブスクロールで即座に動く）に対して canvas の描画が
  // 常に「1 レンダー遅れ」で追従し、スクロール中に目に見えるラグが出ていた
  // （根本原因）。ここでは scroll イベントのたびに、React の状態更新を待たず
  // GraphCanvas.draw() を rAF 内で直接呼び、その時点の生の scrollTop を渡す。
  // rAF で 1 フレームに 1 回だけにまとめる（同フレーム中に複数回 scroll が
  // 発火しても最後に読んだ scrollTop で 1 回描くだけで十分なため）。
  const graphCanvasRef = useRef<GraphCanvasHandle | null>(null);
  const canvasRafRef = useRef<number | null>(null);
  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrollLeftPx(el.scrollLeft);
    if (canvasRafRef.current === null) {
      canvasRafRef.current = requestAnimationFrame(() => {
        canvasRafRef.current = null;
        graphCanvasRef.current?.draw(el.scrollTop);
      });
    }
  }, []);
  useEffect(() => {
    return () => {
      if (canvasRafRef.current !== null) cancelAnimationFrame(canvasRafRef.current);
    };
  }, []);

  const rowVirtualizer = useVirtualizer({
    count: totalRows,
    getScrollElement: () => scrollEl,
    estimateSize: () => rowHeightPx,
    overscan: 16,
  });
  // measure() を安定した参照経由で呼べるようにする（下の layout effect の deps を
  // rowVirtualizer 自体にしないため。useVirtualizer は毎レンダー新しいオブジェクトを
  // 返しうるので、それを直接 deps に入れると effect が無限に再実行されうる）。
  const rowVirtualizerRef = useRef(rowVirtualizer);
  rowVirtualizerRef.current = rowVirtualizer;

  useLayoutEffect(() => {
    if (!scrollEl) return;
    const measure = () => {
      const h = scrollEl.clientHeight;
      setViewportHeight((prev) => (prev === h ? prev : h));
      rowVirtualizerRef.current.measure();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl]);

  const virtualItems = rowVirtualizer.getVirtualItems();

  // 履歴スコープ内の矢印ナビゲーション。上下は WIP + コミット列を移動し、右で
  // 選択コミットの変更ファイル一覧へ入る。Ctrl+Shift+矢印は App の workspace focus が
  // 先に処理するため、ここでは通常の矢印だけを扱う。
  const onHistoryKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (document.querySelector("dialog[open], .modal.modal-open")) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
        !event.nativeEvent.isComposing && event.key.toLowerCase() === "f") {
      event.preventDefault();
      event.stopPropagation();
      setSearchModalOpen(true);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
    if (document.querySelector(".modal.modal-open")) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable=true], .monaco-editor")) return;

    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const current = graphSelection.kind === "wip"
        ? 0
        : Math.max(0, commits.findIndex((commit) => commit.id === graphSelection.id) + 1);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = Math.max(0, Math.min(commits.length, current + delta));
      if (next === current) return;
      event.preventDefault();
      event.stopPropagation();
      if (next === 0) selectWip();
      else selectCommit(commits[next - 1].id);
      rowVirtualizer.scrollToIndex(next, { align: "auto" });
      // Virtualized rows may unmount while scrolling; retain a focus target so the
      // next arrow key continues to be handled by the history scope.
      historyRootRef.current?.focus({ preventScroll: true });
      return;
    }

    if (event.key === "ArrowRight") {
      const targetScope = graphSelection.kind === "wip" ? "staging" : "commit-files";
      const scope = document.querySelector<HTMLElement>(`[data-workspace-scope="${targetScope}"]`);
      if (!scope) return;
      event.preventDefault();
      event.stopPropagation();
      focusWorkspaceScope(scope);
    }
  }, [commits, graphSelection, rowVirtualizer, selectCommit, selectWip]);

  // ページング（item 1）: 仮想化された最後の描画行が履歴末尾の近く（overscan と
  // 同程度の距離）まで来たら次ページを先読みする。fetchNextPage/hasNextPage/
  // isFetchingNextPage は useInfiniteQuery（useLogQuery）が提供する標準 API を
  // そのまま使う — 二重フェッチは isFetchingNextPage ガードと react-query 自体の
  // dedupe で防ぐ。
  const LOAD_MORE_THRESHOLD = 16;
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = logQuery;
  useEffect(() => {
    const lastItem = virtualItems[virtualItems.length - 1];
    if (!lastItem) return;
    if (lastItem.index < totalRows - LOAD_MORE_THRESHOLD) return;
    if (!hasNextPage || isFetchingNextPage) return;
    void fetchNextPage();
  }, [virtualItems, totalRows, hasNextPage, isFetchingNextPage, fetchNextPage]);

  // グラフが（再）表示された時、選択中のコミットまでスクロールして見つけやすくする。
  // このパネルは履歴表示になった時にマウントされるので、初回に一度だけ実行する
  // （その後のクリック選択では自動スクロールしない）。
  //
  // 「一度だけ」を厳密にするために、初回データが揃った時点で必ず didInitialScroll を
  // 立てて武装解除する（＝選択コミットが最初のページに無かった場合でも、以降ページが
  // 継ぎ足されたタイミングでは二度とスクロールしない）。これをしないと、ユーザーが手で
  // スクロールして次ページを読み込んだ拍子に「選択コミットが読み込まれた瞬間その位置へ
  // 引き戻される」＝スクロール位置が飛ぶ不具合（item 2）になる。最初のページに無い遠くの
  // コミットへ飛びたい場合は revealCommit（コミット情報パネルの「グラフで表示」）を使う。
  const didInitialScroll = useRef(false);
  useEffect(() => {
    if (didInitialScroll.current) return;
    // まだ初回ロード中（1 ページ目すら無い）なら、データが来るまで武装したまま待つ。
    if (logQuery.isLoading) return;
    // ここに来た時点で初回ページは確定している → 結果に関わらず今回で武装解除する。
    didInitialScroll.current = true;
    if (graphSelection.kind !== "commit") return;
    const di = commits.findIndex((c) => c.id === graphSelection.id);
    if (di >= 0) {
      rowVirtualizer.scrollToIndex(di + WIP_ROWS, { align: "center" });
    }
  }, [graphSelection, commits, rowVirtualizer, logQuery.isLoading]);

  // オンデマンドの reveal（サイドバーのブランチ単クリック / コミット情報パネルの
  // 「グラフで表示」ボタン等）: revealCommit が graphRevealNonce を進めるたびに、
  // graphRevealTarget（対象コミット id）を locate してからスクロールして見せる。対象が
  // まだ読み込まれていなければ次ページを fetch し、commits が伸びるたびに同じ nonce を
  // 「追跡」して再探索する（見つかるまで page-in）。
  //
  // locate-then-select（旧バグの修正）: revealCommit はもう graphSelection を即座に
  // 対象へ切り替えない（graphRevealTarget を立てるだけ）。そのため、対象がまだグラフに
  // 無い/ページインが必要な間は diff/detail 側（graphSelection を見ている）は何も
  // 読み込まない。対象が実際に commits 内に見つかった時点で初めてこのエフェクトが
  // selectCommit(graphRevealTarget) を呼び、選択とそれに伴う diff 読み込みがちょうど
  // 一度だけ・実在するコミットに対して起きる。見つからず打ち切りになった場合は
  // selectCommit を一切呼ばない（graphSelection は変わらない＝ diff の読み込みも
  // キャンセルも発生しない）。
  //
  // item 1/2 対策: このエフェクトは「reveal 信号（nonce）」にのみ反応し、ただのクリック
  // 選択（selectCommit → graphSelection だけ変わり nonce は据え置き）には決して反応して
  // はいけない。加えて、一度スクロールして解決した nonce に対しては、その後 commits が
  // 伸びても（無限スクロールで次ページが継ぎ足されても）二度とスクロールし直さない。
  // これを resolvedRevealNonce で厳密にガードする:
  //   - 解決済み nonce と一致 → 何もしない（クリック選択・ページ継ぎ足しでは早期 return）
  //   - 新しい nonce（reveal 発火） → 探索。見つかればスクロールして解決印を付けて
  //     選択し、見つからなければ page-in して追跡継続（commits 変化で再実行される）。
  //
  // バグ修正: 対象コミットが現在の表示（refFilterMode によるフィルタ後の log）に
  // そもそも含まれない場合（例: 「現在のブランチ」表示中に別ブランチのコミットへ
  // reveal しようとした）、以前は hasNextPage が尽きるまで際限なく fetchNextPage を
  // 発行し続け、大きなリポジトリでは大量の再レイアウトが連続してグラフが激しく
  // ちらつき（ヘッダーの読み込み済み/総数表示が 1 ページ読むたびに書き換わって
  // 「カウントが切り替わりループしている」ように見える）、最後に何の説明もなく
  // 黙って諦めていた。
  //
  // 対策（本命）: 対象が見つからず、かつ表示ブランチフィルタ（refFilterMode）が
  // 「すべて」より狭い（head/local）場合は、まずフィルタを「すべて」へ 1 回だけ
  // 広げてから探し直す（下の revealWidenedNonceRef 参照）。ブランチをクリックして
  // ジャンプする操作は「そのブランチを見せてほしい」という意図そのものなので、
  // フィルタを広げるのは自然な挙動であり、対象が広げた後の最初の数ページで
  // 見つかる（＝チラつかない）ケースがほとんどになる。override モード
  // （BranchHistoryModal、refsOverride 固定で refFilterMode が効かない）や、
  // 既に「すべて」を見ている場合、広げても尚見つからない場合はこの分岐を通らない。
  //
  // 対策（保険）: それでも見つからない場合に備え、1 回の reveal あたりの page-in
  // 試行回数に小さめの上限（REVEAL_MAX_PAGE_ATTEMPTS）を設け、上限到達 or
  // hasNextPage=false（読み込める分をすべて読んでも見つからない）の時点で探索を
  // 打ち切り、resolvedRevealNonce で武装解除したうえで AlertDialog を出す
  // （無限リトライ・ちらつきをなくし、失敗を必ず表面化する）。
  //
  // 続報（診断: ジャンプ失敗中の diff エディタ枠のちらつき）: このパネル自身は
  // 選択中コミットの行に「見つかるまで」何のハイライト/枠も付けない（selected は
  // graphSelection.id と一致した行にだけ静的に付く box-shadow で、見つかるその瞬間に
  // 一度だけ現れる — 試行のたびに点滅する仕組みはここには無い）。以前の版では
  // revealCommit が selection を即座に対象コミットへ切り替えていたため、非 override・
  // 非検索時に DetailPane 側（useActiveDiffTarget 経由）と共有される「フィルタなし
  // 全履歴」クエリに対して、まだ見つかっていない対象の diff 読み込みが先走って始まり、
  // その後グラフが page-in/スクロールして辿り着く（または失敗する）たびに選択が
  // 差し替わり続けて diff エディタ枠がちらつく／読み込みが取消・再開される、という
  // 見た目上のバグになっていた。上記の locate-then-select 化（selectCommit を「見つけた
  // 瞬間」の一度だけに限定）でこの読み込みの先走り自体を無くした。fetchNextPage の連射
  // に最低間隔（REVEAL_RETRY_DELAY_MS）を挟む対策も、グラフ再レイアウトの頻度を人の目に
  // ちらつきと映らない程度まで下げるため引き続き残す。
  // 保険側の上限は「広げてもなお見つからない／広げられない（override・既に全表示）」
  // ケース専用の小さな予算に絞る。以前は 30 回 (4.5s) 掛けて総当たりしていたため、
  // フィルタ widen 前の版でもヘッダーのカウントが読み込みのたびに書き換わり続けて
  // 目に見えてチラついた。ここを小さくするだけでも「一瞬止まって諦める」に近づくが、
  // 主対策は下の revealWidenedNonceRef によるフィルタ widen。
  const REVEAL_MAX_PAGE_ATTEMPTS = 8;
  const REVEAL_RETRY_DELAY_MS = 150;
  const resolvedRevealNonce = useRef(0);
  const revealAttemptNonceRef = useRef(0);
  const revealAttemptCountRef = useRef(0);
  const revealRetryTimerRef = useRef<number | null>(null);
  // reveal nonce ごとに「フィルタを広げる」を高々 1 回しか行わないためのガード。
  // これが無いと、広げた後も見つからない場合に widen → まだ見つからない → widen …
  // と無限ループしかねない（widen 自体が queryKey を変えて commits を作り直すため）。
  const revealWidenedNonceRef = useRef(0);
  const [revealError, setRevealError] = useState<string | null>(null);
  useEffect(() => {
    if (graphRevealNonce <= 0) return;
    if (resolvedRevealNonce.current === graphRevealNonce) return;
    if (graphRevealTarget === null) return;

    const clearPendingRetry = () => {
      if (revealRetryTimerRef.current !== null) {
        window.clearTimeout(revealRetryTimerRef.current);
        revealRetryTimerRef.current = null;
      }
    };

    // 新しい nonce の追跡を始めるタイミングで試行回数をリセットし、前回の失敗表示を消す。
    // 前の nonce 分の予約済みリトライが残っていれば（連続 reveal 等）合わせて捨てる。
    if (revealAttemptNonceRef.current !== graphRevealNonce) {
      revealAttemptNonceRef.current = graphRevealNonce;
      revealAttemptCountRef.current = 0;
      setRevealError(null);
      clearPendingRetry();
    }

    // フィルタ変更（widen）直後や repo 切り替え直後など、log クエリがまだ 1 ページも
    // 返していない間は「見つからない」と判定しない（commits が一時的に空になるだけの
    // 過渡状態を、hasNextPage=false の genuine miss と混同して即失敗ダイアログを
    // 出してしまわないようにする）。データが来ればこの effect は commits の変化で
    // 再実行される。
    if (logQuery.isLoading) return;

    const di = commits.findIndex((c) => c.id === graphRevealTarget);
    if (di >= 0) {
      clearPendingRetry();
      rowVirtualizer.scrollToIndex(di + WIP_ROWS, { align: "center" });
      resolvedRevealNonce.current = graphRevealNonce;
      // ここで初めて選択する: 対象が実在し locate 済みなので、diff 読み込みは
      // ちょうど一度だけ発生する。
      selectCommit(graphRevealTarget);
      return;
    }

    // 見つからない: まず「フィルタを広げれば見えるかもしれない」ケースを試す。
    // override（refsOverride 固定で refFilterMode 自体が効かない）や、既に「すべて」
    // を表示中の場合はこの widen 自体が無意味なので対象外。nonce ごとに 1 回だけ
    // （revealWidenedNonceRef）。ここで widen したら、新しい queryKey の最初の
    // ページが返ってくるまで待つため即 return する（以降は commits/refFilterMode の
    // 変化で effect が再実行される）。
    if (
      !isOverride &&
      refFilterMode !== "all" &&
      revealWidenedNonceRef.current !== graphRevealNonce
    ) {
      revealWidenedNonceRef.current = graphRevealNonce;
      clearPendingRetry();
      revealAttemptCountRef.current = 0;
      setRefFilterMode("all");
      return;
    }

    // これ以上ページが無い、または（widen 済み／widen 不可の状態での）試行回数の
    // 上限に達したら一度だけ失敗として確定し、二度とリトライしない。graphSelection
    // には一切触れない（selectCommit を呼ばない）ので、diff の読み込み・キャンセルは
    // 起きない。
    if (!hasNextPage || revealAttemptCountRef.current >= REVEAL_MAX_PAGE_ATTEMPTS) {
      clearPendingRetry();
      resolvedRevealNonce.current = graphRevealNonce;
      setRevealError(tr("commitGraphPanel.commitNotFoundInTheCurrent"));
      return;
    }
    // 直前の fetchNextPage からまだ REVEAL_RETRY_DELAY_MS 経っていなければ、その残り
    // 時間だけ待ってから発行する（上のコメント参照: 共有 log クエリへの書き込みを
    // 間引いて diff 側の再描画頻度を下げる）。isFetchingNextPage 中は何もしない
    // （効果は commits/isFetchingNextPage の変化で再実行される）。
    if (!isFetchingNextPage && revealRetryTimerRef.current === null) {
      revealRetryTimerRef.current = window.setTimeout(() => {
        revealRetryTimerRef.current = null;
        revealAttemptCountRef.current += 1;
        void fetchNextPage();
      }, REVEAL_RETRY_DELAY_MS);
    }
  }, [
    graphRevealNonce,
    graphRevealTarget,
    commits,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    rowVirtualizer,
    selectCommit,
    logQuery.isLoading,
    isOverride,
    refFilterMode,
    setRefFilterMode,
  ]);

  // アンマウント時に予約済みの遅延リトライが残っていれば掃除する（stale fetchNextPage
  // 呼び出しの取りこぼし防止）。
  useEffect(() => {
    return () => {
      if (revealRetryTimerRef.current !== null) {
        window.clearTimeout(revealRetryTimerRef.current);
        revealRetryTimerRef.current = null;
      }
    };
  }, []);

  return (
    <div
      ref={historyRootRef}
      data-workspace-scope="history"
      role="region"
      aria-label={tr("terms.history")}
      tabIndex={-1}
      onKeyDown={onHistoryKeyDown}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {/* コミット右クリックメニューから開くダイアログ群（ブランチ/タグの名前入力、
          hard reset の確認）。メニュー自体は commitMenuElement（下の JSX 内）。 */}
      {nameDialog && (
        <NameInputDialog
          title={nameDialog.kind === "branch" ? tr("commitGraphPanel.newBranchHere") : tr("commitGraphPanel.tagHere")}
          label={nameDialog.kind === "branch" ? tr("gitOpsToolbar.newBranchName") : tr("commitGraphPanel.newTagName")}
          placeholder={nameDialog.kind === "branch" ? "feature/my-branch" : "v1.0.0"}
          confirmLabel={tr("gitOpsToolbar.create")}
          busy={createBranchAtMutation.isPending || createTagAtMutation.isPending}
          onConfirm={(name) => {
            if (nameDialog.kind === "branch") {
              createBranchAtMutation.mutate({ name, from: nameDialog.commitId });
            } else {
              createTagAtMutation.mutate({ name, target: nameDialog.commitId });
            }
          }}
          onCancel={() => setNameDialog(null)}
        />
      )}
      {confirmAction && (
        <ConfirmDialog
          title={confirmAction.title}
          message={confirmAction.description}
          confirmLabel={confirmAction.confirmLabel ?? tr("repoSettingsModal.yes")}
          cancelLabel={tr("repoSettingsModal.no")}
          danger={confirmAction.danger}
          onConfirm={() => {
            confirmAction.onConfirm();
            setConfirmAction(null);
          }}
          onCancel={() => setConfirmAction(null)}
        />
      )}
      {revealError && (
        <AlertDialog
          title={tr("commitGraphPanel.jumpFailed")}
          message={revealError}
          onDismiss={() => setRevealError(null)}
        />
      )}

      {/* グラフ直上のツールバー（単一行）: ⚙ Fetch Pull Push ＋ ブランチ 🔍（左、共通の
          GitOpsToolbar。commit 側 StagingView と同じ並び。グラフ側だけ rightSlot に 🔍 検索を
          差す）、表示ブランチ/件数（右＝children の ml-auto クラスタ）。検索条件は 🔍 で開く
          モーダル（CommitSearchModal）で編集する。override（このブランチの履歴を見る＝読み取り
          専用）では showGitOps=false で Sync/＋ブランチを隠すが、🔍 と件数は残す。 */}
      <GitOpsToolbar
        showGitOps={!isOverride}
        rightSlot={
          /* 検索モーダルを開く 🔍。絞り込み中は右上に小さなドットでアクティブを示す。 */
          <button
            type="button"
            className="btn btn-xs btn-ghost relative border border-base-300 shrink-0"
            title={tr("commitGraphPanel.findCommitsCtrlF")}
            aria-keyshortcuts="Control+F"
            aria-label={tr("commitGraphPanel.searchCommits")}
            aria-haspopup="dialog"
            onClick={() => setSearchModalOpen(true)}
          >
            🔍
            {isSearchActive && (
              <span
                className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-primary"
                aria-hidden="true"
              />
            )}
          </button>
        }
      >
        <div className="ml-auto flex min-w-0 items-center gap-1.5 text-xs">
          {!isOverride && (
            <>
              <label className="shrink-0 whitespace-nowrap opacity-70" htmlFor="ref-filter-mode">
                {tr("commitGraphPanel.displayBranch")}
              </label>
              <select
                id="ref-filter-mode"
                className="select select-xs select-bordered min-w-0"
                value={refFilterMode}
                onChange={(e) => setRefFilterMode(e.target.value as RefFilterMode)}
              >
                {REF_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </>
          )}
          <span className="shrink-0 whitespace-nowrap opacity-60">
            {logQuery.isLoading
              ? "loading..."
              : logQuery.isFetchingNextPage
                ? `${commits.length} commits (loading more...)`
                : isSearchActive
                  // 検索中は commitCountQuery（絞り込み前の総数）を分母に出さない —
                  // 分子が「絞り込み後」・分母が「絞り込み前」で意味が食い違うため。
                  ? tr("commitGraphPanel.commitsFiltered", commits.length)
                  : commitCountQuery.isSuccess
                    ? `${commits.length} / ${commitCountQuery.data} commits`
                    : `${commits.length} commits`}
          </span>
          {!isOverride && (
            <button
              type="button"
              className="btn btn-xs btn-ghost border border-base-300 shrink-0"
              title={tr("commitGraphPanel.zoomGraph")}
              onClick={() => setGraphModalOpen(true)}
            >
              {tr("monacoDiffView.zoomIn")}
            </button>
          )}
        </div>
      </GitOpsToolbar>

      <CommitSearchModal
        open={searchModalOpen}
        input={searchInput}
        onChange={setSearchInput}
        onClose={() => setSearchModalOpen(false)}
        onClear={() => {
          setSearchInput(EMPTY_COMMIT_SEARCH_INPUT);
          // 検索クリアは「選択コミットへ再センタリングして良い」唯一のケース。
          // フィルタ済みリストがフル log に差し替わった後、選択中のコミットを
          // 画面中央へ戻す（revealCommit が graphRevealNonce を進め、下の reveal
          // エフェクトが対象を page-in しつつスクロールする）。
          if (graphSelection.kind === "commit") {
            revealCommit(graphSelection.id);
          }
        }}
        // 別ブランチ履歴（override）ビューでは、そのブランチの ref（配列なら先頭）を
        // パス候補の取得元にして、ブランチ限定ファイルも候補に出す。
        overrideRef={refsOverride?.[0]}
      />

      {!repoPath ? (
        <div className="flex flex-1 items-center justify-center text-sm opacity-60">
          {tr("repoEditModal.openARepositoryFirst")}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* 列ヘッダー: 折り返し禁止・単一行。右クリックで列の表示トグルメニュー。
              各セル境界の右端にリサイズハンドル（グラフガターも含む）。 */}
          <div
            className="flex shrink-0 items-center overflow-hidden whitespace-nowrap border-b border-base-300 text-xs font-semibold opacity-60"
            style={{ height: rowHeightPx }}
            onContextMenu={(e) => openColumnMenu(e, columnMenuItems)}
          >
            {/* 行側の横スクロール(scrollEl.scrollLeft、下の scrollLeftPx state)に
                transform で追従させる 1 枚のラッパー。ヘッダー自体は overflow-hidden
                で、はみ出た分は見えないだけ（行と同じ列幅・同じ並びなので、追従させれば
                常にヘッダーラベルが対応する列の真上に来る）。 */}
            <div
              className="flex h-full shrink-0 items-center"
              style={{ transform: `translateX(${-scrollLeftPx}px)` }}
            >
              <div
                className="relative flex h-full shrink-0 items-center px-2"
                style={{ width: gutterWidthPx }}
              >
                {tr("commitGraphPanel.graph")}
                <ColumnResizeHandle onPointerDown={graphResizeStart} />
              </div>
              <div style={{ width: 8 }} className="h-full shrink-0" aria-hidden="true" />
              <div className="flex h-full shrink-0 items-center gap-2 pr-2">
                {columnOrder.map((id) => renderColumnHeader(id))}
              </div>
            </div>
          </div>
          {columnMenuElement}
          {commitMenuElement}

          <div
            ref={setScrollEl}
            className="relative flex-1 overflow-auto"
            onScroll={handleScroll}
          >
            {/* sticky top-0（left は付けない）でスクロールポートの上端にだけ固定する。
                left を付けないことで、canvas は行と同じ横スクロールに追従しつつ
                （スクロール内容の一部として通常フロー配置）、縦方向だけビューポート上端に
                固定され続ける。canvas は「今画面に見えている行」を scrollOffset ベースで
                再描画する。 */}
            <div className="sticky top-0 z-10 h-0">
              <GraphCanvas
                ref={graphCanvasRef}
                rows={layout.rows}
                virtualItems={virtualItems}
                scrollOffset={rowVirtualizer.scrollOffset ?? 0}
                rowHeightPx={rowHeightPx}
                laneWidthPx={laneWidthPx}
                gutterWidthPx={gutterWidthPx}
                viewportHeightPx={viewportHeight}
                nodeRadiusPx={nodeRadiusPx}
                wip={{ headLane }}
              />
            </div>
            <div style={{ height: rowVirtualizer.getTotalSize(), position: "relative" }}>
              {virtualItems.map((vi) => {
                // ── WIP 行（先頭） ──
                if (vi.index === 0) {
                  const selected = graphSelection.kind === "wip";
                  return (
                    <div
                      key="__wip__"
                      data-workspace-entry="wip"
                      data-workspace-selected={selected ? "" : undefined}
                      className={graphRowClass(selected)}
                      style={{
                        height: vi.size,
                        transform: `translateY(${vi.start}px)`,
                        paddingLeft: gutterWidthPx + 8,
                      }}
                      onClick={selectWip}
                      role="button"
                      tabIndex={0}
                    >
                      {columnOrder.map((id) => renderWipCell(id))}
                    </div>
                  );
                }

                const dataIndex = vi.index - WIP_ROWS;
                const row = layout.rows[dataIndex];
                const commit = commits[dataIndex];
                if (!row || !commit) return null;
                const selected =
                  graphSelection.kind === "commit" && commit.id === graphSelection.id;
                const unpushed = unpushedSet.has(commit.id);
                return (
                  <div
                    key={vi.key}
                    data-workspace-entry={commit.id}
                    data-workspace-selected={selected ? "" : undefined}
                    className={graphRowClass(selected, unpushed)}
                    style={{
                      height: vi.size,
                      transform: `translateY(${vi.start}px)`,
                      paddingLeft: gutterWidthPx + 8,
                    }}
                    onClick={() => selectCommit(commit.id)}
                    onContextMenu={(e) => openCommitMenu(e, buildCommitMenuItems(commit))}
                    role="button"
                    tabIndex={0}
                  >
                    {columnOrder.map((id) => renderCommitCell(id, commit, row, unpushed))}
                  </div>
                );
              })}
            </div>
            {/* ページング（item 1）: 次ページ取得中はスクロール末尾に控えめな
                読み込み中表示を出す。仮想化された行の外（通常フローの兄弟要素）
                なので totalSize の計算やレーン計算には影響しない。 */}
            {isFetchingNextPage && (
              <div className="w-full py-2 text-center text-xs opacity-50">
                {tr("commitGraphPanel.loadingMore")}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

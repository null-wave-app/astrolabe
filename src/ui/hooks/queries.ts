import { useInfiniteQuery, useQuery, type QueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { CommitSearchFilters } from "../../lib/commitSearch";
import { refsForFilterMode, useAppStore, type RefFilterMode } from "../../store/app";

// 共有 query key。invalidate 時にあちこちで文字列を打ち直さないための集約置き場。
export const queryKeys = {
  currentRepo: ["currentRepo"] as const,
  status: (repoPath: string | null) => ["status", repoPath] as const,
  log: (
    repoPath: string | null,
    refFilterMode: RefFilterMode,
    limit: number,
    searchFilters: CommitSearchFilters,
    refsOverride?: string[],
  ) => ["log", repoPath, refFilterMode, limit, searchFilters, refsOverride ?? null] as const,
  headCommit: (repoPath: string | null) => ["headCommit", repoPath] as const,
  branches: (repoPath: string | null) => ["branches", repoPath] as const,
  commitCount: (repoPath: string | null, refFilterMode: RefFilterMode, refsOverride?: string[]) =>
    ["commitCount", repoPath, refFilterMode, refsOverride ?? null] as const,
};

/**
 * あるクエリキーが「今のリポジトリに属する」かどうかを判定する。
 *
 * **不変条件（このアプリのルール）**: リポジトリに紐づくクエリのキーは、
 * 必ず `repoPath` をそのままの文字列で要素に含める。
 *
 * これを守っていれば、リポジトリ切替時の invalidate は「キーに repoPath を含む
 * クエリ全部」という 1 つの述語で機械的に導ける。列挙したリストを手で保守する
 * 必要が無くなるので、**後から追加したクエリが漏れる余地が構造的に消える**。
 *
 * この不変条件は `queries.invariant.test.ts` が実ソースを走査して検査する
 * （新しいクエリが repoPath を含めずに追加されたらテストが落ちる）。
 */
export function isRepoScopedKey(key: readonly unknown[], repoPath: string | null): boolean {
  if (repoPath === null) return false;
  return key.some((part) => part === repoPath);
}

/**
 * repo を開いた/切り替えた/commit した後にまとめて呼ぶ invalidate ヘルパ。
 *
 * かつては invalidate 対象のキーを1つずつ列挙していたが、クエリが増えるたびに
 * 追記が必要で、実際に Tags/Stashes/Worktrees と閲覧モード系が長く漏れていた
 * （リポジトリタブを切り替えても F5 まで前のリポジトリの内容が残る不具合）。
 * 列挙をやめ、「キーに repoPath を含むものは全部」という述語に置き換えてある。
 *
 * バックエンドのコマンドは AppState のアクティブリポジトリを暗黙に参照する一方、
 * フロントは応答性のため `setRepoPath` を同期先行させるため、切替直後の再取得を
 * ここで明示的に促す必要がある（この構造自体は据え置き）。
 */
export function invalidateRepoQueries(qc: QueryClient, repoPath: string | null): void {
  // currentRepo はどのリポジトリにも属さない（「今開いているのは何か」自体）ので個別に。
  void qc.invalidateQueries({ queryKey: queryKeys.currentRepo });

  // リポジトリに紐づくクエリを一括で。新しく追加されたクエリも自動的に対象になる。
  void qc.invalidateQueries({
    predicate: (q) => isRepoScopedKey(q.queryKey, repoPath),
  });

  // diff と fileContent は「ステージ操作でワーキングツリーの中身が変わった」ときに
  // repoPath を問わず捨てたい（HunkStagingPanel / MonacoDiffView が古い FileDiff を
  // 抱えたままだと、続く hunk 操作が古いパッチを当てて失敗する）。
  // 上の述語でも拾えるが、repoPath が null のケースも含めて確実に落とすため明示的に残す。
  void qc.invalidateQueries({ queryKey: ["diff"] });
  void qc.invalidateQueries({ queryKey: ["fileContent"] });
}

/** Before revealing an optimistically selected repo, discard any cache entries that could have
 * been populated while a different repo was still backend-active. Invalidation alone leaves
 * stale data visible during the refetch. */
export function clearRepoQueriesBeforeReveal(qc: QueryClient, repoPath: string | null): void {
  qc.removeQueries({ predicate: (query) => isRepoScopedKey(query.queryKey, repoPath) });
  invalidateRepoQueries(qc, repoPath);
}

export function useCurrentRepoQuery() {
  return useQuery({
    queryKey: queryKeys.currentRepo,
    queryFn: () => workspace.currentRepo(),
    retry: false,
  });
}

export function useStatusQuery() {
  const repoPath = useAppStore((s) => s.repoPath);
  return useQuery({
    queryKey: queryKeys.status(repoPath),
    // タブは表示を先に切り替え、バックエンドの openRepo は非同期で追随する。
    // ここで対象パスを明示しないと、その短い隙間に前の repo の status を新しい
    // query key へ格納してしまい、F5 まで Staging が古く見えることがある。
    queryFn: () => workspace.status(repoPath ?? undefined),
    enabled: repoPath !== null,
  });
}

/** 1 ページあたりの取得件数。巨大リポジトリ（例: stable-diffusion-webui）でも
 * 初回表示を軽くするため、全履歴を一度に取らずページングする（下記 useInfiniteQuery）。 */
const LOG_PAGE_SIZE = 500;

/**
 * コミット履歴のページング取得。`@tanstack/react-query` の useInfiniteQuery を使い、
 * `skip`/`limit` ベースでページを積み増す。`select` で `data.pages` を 1 本の配列に
 * 平坦化して返すため、呼び出し側（CommitGraphPanel, useActiveDiffTarget 等）から見た
 * `logQuery.data` の型は従来通り `Commit[]` のまま — 追加で `fetchNextPage` /
 * `hasNextPage` / `isFetchingNextPage` を使いたい呼び出し側だけがそれらを参照すればよい。
 *
 * ページ終端の判定: 返ってきたページの件数が LOG_PAGE_SIZE 未満なら「これが最後」
 * とみなし `getNextPageParam` が undefined を返す（= hasNextPage が false になる）。
 *
 * repoPath / refFilterMode / searchFilters（grep・author・path）が変わると queryKey
 * 自体が変わるため、react-query は別キャッシュエントリとして扱い、pageParams は
 * 自動的に [0] から再スタートする（＝ページングのリセットに特別なコードは不要）。
 *
 * `searchFilters` はコミット検索バー（CommitGraphPanel 内のローカル state。
 * lib/commitSearch.ts 参照）から渡される任意パラメータ。省略時（呼び出し側:
 * useActiveDiffTarget, DetailPane）は従来通りフィルタなしの全履歴を取得する。
 * バックエンドの `log` が既に grep/author/path で絞り込んだ結果を返すため、
 * グラフはその絞り込み済みコミット列からそのまま layout を組む（＝グラフ自体は
 * 「一致したコミットだけのグラフ」になる。これは git log の標準的な挙動に合わせた
 * 意図的な仕様で、フィルタなし時の祖先線と完全一致しない場合がある）。
 *
 * `refsOverride` は「このブランチの履歴を見る」モーダル（BranchHistoryModal）用。
 * 渡された場合はストアの `refFilterMode`（現在のブランチ/ローカル/すべて）を無視して
 * その refs をそのまま `workspace.log` に渡す（＝指定したブランチだけを主系統とした
 * 履歴になる）。query key にも含めるため、通常モードとキャッシュが混ざらない。
 */
export function useLogQuery(searchFilters?: CommitSearchFilters, refsOverride?: string[]) {
  const repoPath = useAppStore((s) => s.repoPath);
  const refFilterMode = useAppStore((s) => s.refFilterMode);
  // CommitSearchFilters は LogOptions の検索系サブセットとフィールド名が 1:1 で揃えて
  // あるため（lib/commitSearch.ts 参照）、そのまま query key に含め、`...filters` で
  // LogOptions に展開できる。空条件は正規化済みなら undefined なので log にも渡らない。
  const filters: CommitSearchFilters = searchFilters ?? {};
  const refs = refsOverride ?? refsForFilterMode(refFilterMode);
  return useInfiniteQuery({
    queryKey: queryKeys.log(repoPath, refFilterMode, LOG_PAGE_SIZE, filters, refsOverride),
    queryFn: ({ pageParam }) =>
      workspace.log({
        skip: pageParam,
        limit: LOG_PAGE_SIZE,
        refs,
        ...filters,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.length < LOG_PAGE_SIZE ? undefined : allPages.length * LOG_PAGE_SIZE,
    enabled: repoPath !== null,
    select: (data) => data.pages.flat(),
  });
}

/** 現在の HEAD コミット id。staged 差分（index vs HEAD）を Monaco に出すために使う。 */
export function useHeadCommitQuery() {
  const repoPath = useAppStore((s) => s.repoPath);
  return useQuery({
    queryKey: queryKeys.headCommit(repoPath),
    queryFn: async () => {
      const commits = await workspace.log({ skip: 0, limit: 1 });
      return commits[0]?.id ?? null;
    },
    enabled: repoPath !== null,
  });
}

/** 表示 refs に対する総コミット数（グラフヘッダーの「読み込み済み / 総数」表示用）。
 * ref フィルタ（現在のブランチ/ローカル/すべて）と同じ `refsForFilterMode` を使うため、
 * ログの取得範囲と分母が食い違わない。取得できない/未取得の間は呼び出し側が
 * 読み込み済み件数のみへフォールバックする（isSuccess で判定）。
 *
 * `refsOverride` は useLogQuery と同じ意味（BranchHistoryModal 用）。渡された場合は
 * その refs に対する総数を返す。 */
export function useCommitCountQuery(refsOverride?: string[]) {
  const repoPath = useAppStore((s) => s.repoPath);
  const refFilterMode = useAppStore((s) => s.refFilterMode);
  const refs = refsOverride ?? refsForFilterMode(refFilterMode);
  return useQuery({
    queryKey: queryKeys.commitCount(repoPath, refFilterMode, refsOverride),
    queryFn: () => workspace.commitCount(refs),
    enabled: repoPath !== null,
  });
}

/** ローカル/リモートブランチ一覧（サイドバー）。 */
export function useBranchesQuery() {
  const repoPath = useAppStore((s) => s.repoPath);
  return useQuery({
    queryKey: queryKeys.branches(repoPath),
    queryFn: () => workspace.branches(),
    enabled: repoPath !== null,
  });
}

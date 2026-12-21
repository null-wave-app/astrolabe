// §17 の「翻訳層」の基盤。
// バックエンドは生の git エラーを投げず、この GitError に翻訳して返す。
// フロントは kind に応じて平易な説明 + actions のダイアログを出す。

export type GitErrorKind =
  | "canceled" // UI切替等で不要になった読取ジョブ。エラー表示しない
  | "uncommittedChangesBlockSwitch" // switch できない（未保存の変更）
  | "mergeInProgress" // マージ進行中で切替不可（中止 or 続行を選ばせる）
  | "branchNotFullyMerged" // git branch -d が未マージのため拒否した
  | "mergeConflict"
  | "lineEndingZombie" // 改行コード不一致による無限差分（§11）
  | "authRequired" // 認証が必要（§10）
  | "hostKeyUnknown" // 未知 host の鍵確認（§10、ダイアログで代行）
  | "nothingToCommit"
  | "detachedHead"
  | "networkError"
  | "notARepository"
  | "indexLockExists" // .git/index.lock 残骸（別プロセス or 異常終了）。削除して再試行
  | "noUpstream" // 現在ブランチに追跡先が無く pull/push できない（--set-upstream で解決）
  | "unknown";

export interface GitAction {
  /** バックエンドが解釈する操作 id（例 "stashAndSwitch"） */
  id: string;
  /** ボタン表示名 */
  label: string;
  /** 破壊的操作（確認を強める / ⚠表示） */
  danger?: boolean;
}

export interface GitError {
  kind: GitErrorKind;
  /** 平易な説明（翻訳済み）。生の git 文言は出さない */
  message: string;
  /** 生の stderr（詳細表示・パワーユーザー向けに残す） */
  raw?: string;
  /** 提示する次の一手（§17） */
  actions?: GitAction[];
}

export function isGitError(e: unknown): e is GitError {
  return (
    typeof e === "object" &&
    e !== null &&
    "kind" in e &&
    "message" in e
  );
}

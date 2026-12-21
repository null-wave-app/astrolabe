import { useMemo } from "react";

import type { ContentRef, DiffOptions, FileContent, FileDiff } from "../../domain/diff";
import type { Commit } from "../../domain/types";
import { useAppStore } from "../../store/app";
import { useStatusQuery } from "../hooks/queries";

/** diff() 呼び出しの既定オプション（MVP: whitespace 無視なし、3行コンテキスト）。 */
export const DEFAULT_DIFF_OPTIONS: DiffOptions = {
  whitespace: "none",
  ignoreCrAtEol: false,
  contextLines: 3,
};

/** original/modified いずれかの内容取得先を表す。ref === null は「存在しない側」
 * (追加/削除/untracked) を意味し、synthetic な空 FileContent を使う。 */
export interface DiffTarget {
  /** ファイルリスト/タイトル表示用のパス */
  path: string;
  originalRef: ContentRef | null;
  originalPath: string;
  modifiedRef: ContentRef | null;
  modifiedPath: string;
}

export function emptyFileContent(path: string): FileContent {
  return { path, text: "", encoding: "utf-8", isBinary: false, omitted: false };
}

/**
 * ブランチ間差分の 1 ファイルを Monaco に流すための DiffTarget を組み立てる。
 *
 * range diff は `from=比較元(base), to=比較先(compare)`（＝ `base...compare` / `base..compare`）
 * なので、FileDiff の oldPath は base 側パス、newPath は compare 側パス。
 * - original 側（左）= base のファイル（追加ファイルなら base に存在しないので null=空）
 * - modified 側（右）= compare のファイル（削除ファイルなら compare に存在しないので null=空）
 *
 * originalRefId / modifiedRefId は呼び出し側で解決済みの ContentRef.Commit.id（ブランチ名 or
 * merge-base の SHA）。「分岐点(3-dot)」なら originalRefId は merge-base コミットの SHA、
 * 「最新(2-dot)」なら base ブランチ tip の名前が渡ってくる。ここでは orientation の組み立てのみ
 * を担い、どの ref を基準にするか（分岐点/最新）は呼び出し側の責務。
 *
 * Monaco 非依存の純関数。テストがこのモジュール単体を import して検証できる。
 */
export function buildBranchDiffTarget(
  file: FileDiff,
  originalRefId: string,
  modifiedRefId: string,
): DiffTarget {
  const isAdded = file.status === "added";
  const isDeleted = file.status === "deleted";
  const modifiedPath = file.newPath;
  const originalPath = file.oldPath ?? modifiedPath;
  return {
    path: modifiedPath,
    // added: base(=original) に存在しない → null。それ以外は base の全文を表示。
    originalRef: isAdded ? null : { kind: "commit", id: originalRefId },
    originalPath,
    // deleted: compare(=modified) に存在しない → null。それ以外は compare の全文を表示。
    modifiedRef: isDeleted ? null : { kind: "commit", id: modifiedRefId },
    modifiedPath,
  };
}

/**
 * selectedFileSource/selectedFilePath（store）から、Monaco に渡す
 * original/modified の取得先を組み立てる。バックエンド呼び出しはしない
 * （呼び出し側の useQuery が実際の FileContent 取得を担当）。
 */
export function useDiffTarget(
  commits: Commit[],
  commitFileDiffs: FileDiff[] | undefined,
  headCommitId: string | null | undefined,
): DiffTarget | null {
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const selectedFileSource = useAppStore((s) => s.selectedFileSource);
  const statusQuery = useStatusQuery();

  return useMemo(() => {
    if (!selectedFilePath || !selectedFileSource) return null;

    if (selectedFileSource.kind === "commit") {
      const commitId = selectedFileSource.commitId;
      const commit = commits.find((c) => c.id === commitId);

      const fileDiff = commitFileDiffs?.find(
        (f) => f.newPath === selectedFilePath || f.oldPath === selectedFilePath,
      );
      const modifiedPath = fileDiff?.newPath ?? selectedFilePath;
      const originalPath = fileDiff?.oldPath ?? modifiedPath;
      const isAdded = fileDiff?.status === "added";
      const isDeleted = fileDiff?.status === "deleted";

      // 親（左）側の解決を log（commits 配列）に依存させない。コミット検索
      // （pickaxe -S/-G / grep / path）が有効なとき、選択コミットは useActiveDiffTarget
      // 側の「フィルタなし・ページング済み」log にまだ載っていない（履歴の奥にある）
      // ことが多く、commits.find が undefined を返して target 全体が null になり、
      // クリックしたファイルの diff が一切出なかった（バグ#2 の根本原因）。
      // commit-file diff は本質的に `<commit>^ vs <commit>` なので log のフィルタとは
      // 独立に計算できる: commit が手元にあれば第1親 SHA を、無ければ rev 式 `<id>^`
      // を使う（バックエンドは `git show <id>^:path` で第1親版を解決する。親を持たない
      // ルートコミットの全ファイルは added 判定になり下の isAdded 分岐で null 側に落ちる）。
      const originalRef: ContentRef | null = isAdded
        ? null
        : commit
          ? commit.parents.length > 0
            ? { kind: "commit", id: commit.parents[0] }
            : null
          : { kind: "commit", id: `${commitId}^` };

      return {
        path: modifiedPath,
        originalRef,
        originalPath,
        modifiedRef: isDeleted ? null : { kind: "commit", id: commitId },
        modifiedPath,
      };
    }

    const list =
      selectedFileSource.kind === "staged"
        ? statusQuery.data?.staged
        : selectedFileSource.kind === "unstaged"
          ? statusQuery.data?.unstaged
          : statusQuery.data?.conflicted;
    const change = list?.find((f) => f.path === selectedFilePath);
    const isUntracked = change?.unstaged === "untracked";

    if (selectedFileSource.kind === "staged") {
      // index vs HEAD。staged 削除は index にエントリが無い（右側は空）ので、
      // 追加ファイルで左側を null にするのと同様に modifiedRef を null にして、
      // HEAD の内容を全削除行として表示する（バグ#1）。
      const isStagedDeleted = change?.staged === "deleted";
      return {
        path: selectedFilePath,
        originalRef: headCommitId ? { kind: "commit", id: headCommitId } : null,
        originalPath: selectedFilePath,
        modifiedRef: isStagedDeleted ? null : { kind: "index" },
        modifiedPath: selectedFilePath,
      };
    }

    if (selectedFileSource.kind === "conflicted") {
      // マージ競合中は stage 0 が存在しない（index に stage 1=base / 2=ours / 3=theirs）。
      // ours(stage 2) → 競合マーカー入りの作業ファイル、という向きで差分を表示する。
      // stage 2 が無い競合（add/add 等）では show_bytes_or_empty が空を返し、
      // 作業ファイル全体が追加として表示されるだけでエラーにはならない。
      return {
        path: selectedFilePath,
        originalRef: { kind: "stage", stage: 2 },
        originalPath: selectedFilePath,
        modifiedRef: { kind: "workdir" },
        modifiedPath: selectedFilePath,
      };
    }

    // unstaged: worktree vs index. untracked ファイルは index に存在しない。
    // 未ステージ削除は作業ツリーにファイルが無い（右側は空）ので modifiedRef を
    // null にし、ベースライン（index）の内容を全削除行として表示する（バグ#1）。
    const isUnstagedDeleted = change?.unstaged === "deleted";
    return {
      path: selectedFilePath,
      originalRef: isUntracked ? null : { kind: "index" },
      originalPath: selectedFilePath,
      modifiedRef: isUnstagedDeleted ? null : { kind: "workdir" },
      modifiedPath: selectedFilePath,
    };
  }, [selectedFilePath, selectedFileSource, commits, commitFileDiffs, headCommitId, statusQuery.data]);
}

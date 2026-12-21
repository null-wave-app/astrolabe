import { tr } from "../../lib/i18n";
import type { ChangeType } from "../../domain/types";

/**
 * ファイルステータスのアイコン（BranchDiffModal の AMDR グリフを共有化したもの）。
 * staging の ChangeType（added/modified/deleted/renamed/copied/typeChange/untracked/
 * ignored/conflicted）に加え、コミット間差分（FileDiff.status）専用の "binary" も扱う。
 * FileDiff.status の他の値（added/modified/deleted/renamed/copied）は ChangeType の
 * サブセットとして一致するのでそのまま渡せる。これにより commit/branch 差分の変更ファイル
 * 一覧（CommitFilesView / BranchDiffModal 等）も staging（StagingView の FileRow）と
 * 同じアイコン・色・ツールチップを共有できる（drift 防止）。
 *
 * 幅は従来の A/M/D 文字と同じ w-3 を保つ（行レイアウト・名前の左端がぶれない）。
 * 2 文字グリフ（untracked の "＋?"）は w-3 の中で text-center により対称にはみ出すが、
 * セル幅自体は固定なので後続の flex 要素（ファイル名）は押し出されない。
 *
 * astrolabe テーマは --color-error を紫に再定義しているため、緑/赤で読ませたい
 * added/untracked/deleted はテーマ非依存の text-green-500 / text-red-500 を明示的に使う
 * （DiffStat / BranchDiffModal と同じ事情）。
 */

/** FileStatusIcon が表示できるステータス全体。staging の ChangeType ＋ 差分専用の "binary"。 */
export type FileStatusKind = ChangeType | "binary";

/** 各ステータスのアイコン文字。 */
const STATUS_GLYPH: Record<FileStatusKind, string> = {
  added: "+",
  modified: "●",
  deleted: "−",
  renamed: "R",
  copied: "C",
  typeChange: "T",
  // 未追跡は「これから新規追加される候補」であることを "＋?" で示す（tracked な added と区別）。
  untracked: "＋?",
  ignored: "!",
  conflicted: "!",
  binary: "◆",
};

/** R/C/T/◆ などが謎にならないよう、全ステータスに日本語ツールチップを付ける。 */
const STATUS_TOOLTIP: Record<FileStatusKind, string> = {
  added: tr("fileStatusIcon.newlyAddedFiles"),
  modified: tr("fileStatusIcon.modifiedFiles"),
  deleted: tr("fileStatusIcon.deletedFile"),
  renamed: tr("fileStatusIcon.renamedFilesPathChanged"),
  copied: tr("fileStatusIcon.copiedFiles"),
  typeChange: tr("fileStatusIcon.fileTypeChanged"),
  untracked: tr("fileStatusIcon.newUntrackedFiles"),
  ignored: tr("fileStatusIcon.ignoredFiles"),
  conflicted: tr("fileStatusIcon.conflictedFile"),
  binary: tr("fileStatusIcon.binaryFile"),
};

/** ステータスの色。added/untracked=緑, deleted=赤（テーマ非依存の明示色）。 */
function statusColor(type: FileStatusKind): string {
  switch (type) {
    case "added":
    case "untracked":
      return "text-green-500";
    case "deleted":
      return "text-red-500";
    case "conflicted":
      return "text-warning";
    case "renamed":
    case "copied":
      return "text-secondary";
    case "binary":
      return "opacity-60";
    default:
      return "text-info";
  }
}

/** 短い日本語ラベル（アイコンとは別に語で見せたい箇所向け。untracked=「新規」）。 */
const STATUS_LABEL: Record<FileStatusKind, string> = {
  added: tr("fileStatusIcon.new"),
  modified: tr("status.modified"),
  deleted: tr("status.deleted"),
  renamed: tr("fileStatusIcon.renamed"),
  copied: tr("fileStatusIcon.copy"),
  typeChange: tr("fileStatusIcon.typeChanged"),
  untracked: tr("fileStatusIcon.new"),
  ignored: tr("fileStatusIcon.ignored"),
  conflicted: tr("fileStatusIcon.conflict"),
  binary: tr("fileStatusIcon.binary"),
};

/** ChangeType → 短い日本語ラベル（コンポーネント外からも使えるよう公開）。 */
export function changeTypeLabel(type: ChangeType): string {
  return STATUS_LABEL[type];
}

export interface FileStatusIconProps {
  /** 表示するステータス。未指定（ツリーで FileChange が引けない等）は幅だけの空セル。 */
  status?: FileStatusKind;
  /** title / aria-label を上書きしたい場合に指定（既定は日本語ツールチップ）。 */
  title?: string;
}

/**
 * 色付きグリフ + ツールチップの単一セル。staging の FileRow（フラット / ツリー）で
 * 従来のアドホックな 1 文字ラベルを置き換えて使う。
 */
export function FileStatusIcon({ status, title }: FileStatusIconProps) {
  if (!status) return <span className="w-3 shrink-0" />;
  const tip = title ?? STATUS_TOOLTIP[status];
  return (
    <span
      className={`w-3 shrink-0 text-center font-mono text-[0.7rem] font-semibold leading-5 ${statusColor(status)}`}
      title={tip}
      aria-label={tip}
    >
      {STATUS_GLYPH[status]}
    </span>
  );
}

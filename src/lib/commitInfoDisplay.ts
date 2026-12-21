import { tr } from "./i18n";
/**
 * コミット情報パネル（`CommitInfoPanel`）の表示項目トグル設定。
 *
 * `uiScale.ts` と同じパターン: pure/framework-agnostic（React/Zustand 非依存）で
 * localStorage に永続化する。`store/app.ts` には入れない — グラフ選択や repo 状態とは
 * ライフサイクルが異なる「UI 表示設定」なので、uiScale と同じ置き場が適切。
 */

export type CommitInfoField = "hash" | "parents" | "author" | "date" | "committer" | "message";

export type CommitInfoFields = Record<CommitInfoField, boolean>;

const STORAGE_KEY = "gitgui.commitInfoFields";

/** 既定は hash + message のみ（ユーザーが「それが本当に見たいもの」と明言した最小構成）。 */
const DEFAULT_FIELDS: CommitInfoFields = {
  hash: true,
  parents: false,
  author: false,
  date: false,
  committer: false,
  message: true,
};

export const COMMIT_INFO_FIELD_ORDER: CommitInfoField[] = [
  "hash",
  "parents",
  "author",
  "date",
  "committer",
  "message",
];

export const COMMIT_INFO_FIELD_LABELS: Record<CommitInfoField, string> = {
  hash: tr("commitInfoDisplay.hash"),
  parents: tr("commitInfoDisplay.parentCommit"),
  author: tr("commitInfoDisplay.author"),
  date: tr("commitInfoDisplay.dateAndTime"),
  committer: tr("commitInfoDisplay.committer"),
  message: tr("commitInfoDisplay.message"),
};

function isValidField(key: string): key is CommitInfoField {
  return (COMMIT_INFO_FIELD_ORDER as string[]).includes(key);
}

/** 保存済みのトグル状態を読む。未保存/壊れている場合は既定値にフォールバックする。 */
export function getCommitInfoFields(): CommitInfoFields {
  if (typeof localStorage === "undefined") return { ...DEFAULT_FIELDS };

  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return { ...DEFAULT_FIELDS };

  try {
    const parsed = JSON.parse(raw) as Partial<Record<string, unknown>>;
    const merged = { ...DEFAULT_FIELDS };
    for (const key of COMMIT_INFO_FIELD_ORDER) {
      const v = parsed[key];
      if (typeof v === "boolean") merged[key] = v;
    }
    return merged;
  } catch {
    return { ...DEFAULT_FIELDS };
  }
}

export function setCommitInfoFields(fields: CommitInfoFields): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(fields));
}

/** 1 項目のトグルを反転させて保存し、新しい状態を返す。 */
export function toggleCommitInfoField(field: CommitInfoField): CommitInfoFields {
  const current = getCommitInfoFields();
  const next: CommitInfoFields = { ...current, [field]: !current[field] };
  setCommitInfoFields(next);
  return next;
}

export function isCommitInfoField(key: string): key is CommitInfoField {
  return isValidField(key);
}

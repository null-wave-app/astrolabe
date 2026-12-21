import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";

import type { FileChange } from "../../domain/types";

/**
 * 一部選択の件数がこれを超えたら警告を出す。git 2.36 / Windows の実測では 600 件前後で
 * `cannot spawn git: Filename too long`（コマンドライン長上限）に当たるため、
 * 余裕を見た値にしている。
 */
const MANY_PATHS_WARNING = 400;

export interface StashFileRow {
  path: string;
  /** 未追跡ファイル（`?? path` 由来）。stash に含めるには includeUntracked (-u) が必要。 */
  untracked: boolean;
  /** ステージ済み変更を含むか。 */
  staged: boolean;
}

/**
 * status.staged / status.unstaged から、モーダルに出す「変更ファイル一覧」を
 * 1 パスにつき 1 行へ畳み込む。部分ステージのファイル（一部だけ git add 済み）は
 * staged 配列にも unstaged 配列にも同じ path で出現するため、Map でユニーク化する。
 */
export function buildStashFileRows(staged: FileChange[], unstaged: FileChange[]): StashFileRow[] {
  const rows = new Map<string, StashFileRow>();
  for (const f of staged) {
    const existing = rows.get(f.path);
    rows.set(f.path, { path: f.path, untracked: existing?.untracked ?? false, staged: true });
  }
  for (const f of unstaged) {
    const isUntracked = f.unstaged === "untracked";
    const existing = rows.get(f.path);
    rows.set(f.path, {
      path: f.path,
      untracked: isUntracked || (existing?.untracked ?? false),
      staged: existing?.staged ?? false,
    });
  }
  return Array.from(rows.values()).sort((a, b) => a.path.localeCompare(b.path));
}

export interface StashCreateSubmitArgs {
  message?: string;
  includeUntracked: boolean;
  /**
   * 退避対象を絞る場合のパス一覧。**全ファイルを選んだ場合は undefined**（＝pathspec を
   * 使わない素の `git stash push`）。
   *
   * 「成功したと言われたのに git status に変更がたくさん残っている」不具合の対策。
   * 常に pathspec を渡していると、アプリが把握しているファイル一覧が実際の変更集合と
   * 少しでもずれた場合（status の取得タイミング、畳まれた未追跡ディレクトリ等）に、
   * 漏れたファイルが退避されないまま git は exit 0 を返してしまう。
   * 「全部」は git 自身に全部の判断を委ねるのが最も確実。
   */
  paths?: string[];
}

export interface StashCreateModalProps {
  /** useStatusQuery().data?.staged ?? [] */
  staged: FileChange[];
  /** useStatusQuery().data?.unstaged ?? [] */
  unstaged: FileChange[];
  busy?: boolean;
  onConfirm: (args: StashCreateSubmitArgs) => void;
  onCancel: () => void;
}

/**
 * 「Stash」ボタンから開く、ファイル選択つきの stash 作成モーダル。
 * NameInputDialog / StashReturnPrompt と同じ modal modal-open スタイルを踏襲する
 * （共有モーダルコンポーネントは無い方針のためこのファイルにローカル実装）。
 * チェックしたファイルだけを `git stash push -- <paths>` で退避する
 * （workspace.stashCreate の paths 引数、§Stash ボタン機能）。1 件もチェックしない
 * 状態では「何を stash するか」が曖昧になるため [決定] を無効化する。
 */
export function StashCreateModal({
  staged,
  unstaged,
  busy = false,
  onConfirm,
  onCancel,
}: StashCreateModalProps) {
  const rows = useMemo(() => buildStashFileRows(staged, unstaged), [staged, unstaged]);

  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(false);
  // 初期状態は「全部チェック」（従来の stash-all に近い体験）。ここから絞り込める。
  const [checked, setChecked] = useState<Set<string>>(() => new Set(rows.map((r) => r.path)));

  // rows はマウント後に増減しうる（status クエリがまだ読み込み中にモーダルを開くと空で
  // 始まり、直後に実データが届く）。初期化を useState の初期値だけに頼ると、その場合に
  // 「一覧には出ているのに 1 つもチェックされていない＝決定が押せない」状態になっていた。
  // 新しく現れた path は既定でチェックし、消えた path は落とす。ユーザーが明示的に外した
  // チェックは knownPaths に記録済みなので復活させない。
  const knownPaths = useRef<Set<string>>(new Set(rows.map((r) => r.path)));
  useEffect(() => {
    const current = new Set(rows.map((r) => r.path));
    const appeared = rows.map((r) => r.path).filter((p) => !knownPaths.current.has(p));
    knownPaths.current = current;
    setChecked((prev) => {
      const next = new Set<string>();
      // 既存の選択のうち、まだ存在する path だけ引き継ぐ。
      for (const p of prev) if (current.has(p)) next.add(p);
      // 新規に現れた path は既定でチェック（初期＝全部チェックの方針を維持）。
      for (const p of appeared) next.add(p);
      return next;
    });
  }, [rows]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  const toggle = (path: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const checkAll = () => setChecked(new Set(rows.map((r) => r.path)));
  const checkChangesOnly = () => setChecked(new Set(rows.filter((r) => !r.untracked).map((r) => r.path)));
  const clearAll = () => setChecked(new Set());

  const checkedPaths = useMemo(
    () => rows.filter((r) => checked.has(r.path)).map((r) => r.path),
    [rows, checked],
  );
  // チェック済みに未追跡ファイルが含まれるなら、-u を付けないと `git stash push --
  // <paths>` がそのファイルを無視してしまう（pathspec を指定していても untracked
  // は -u 必須のため）。トグルの状態に関わらず自動的に含めて事故を防ぐ。
  const effectiveIncludeUntracked =
    includeUntracked || rows.some((r) => checked.has(r.path) && r.untracked);

  // 全ファイルを選んでいるなら pathspec を渡さない（取りこぼしを構造的に無くす）。
  const allChecked = rows.length > 0 && checkedPaths.length === rows.length;

  const submit = () => {
    if (checkedPaths.length === 0 || busy) return;
    onConfirm({
      message: message.trim() ? message.trim() : undefined,
      includeUntracked: effectiveIncludeUntracked,
      paths: allChecked ? undefined : checkedPaths,
    });
  };

  return (
    <div className="modal modal-open" role="dialog">
      {/* 他モーダルと同じ中央寄せ。modal-box-safe で高さを 100vh-5rem に制限し、中央でも
          カスタムタイトルバー裏に潜らない。中身は flex-col で、ファイルリストだけ
          スクロールさせてヘッダ/フッタは常に見えるようにする。 */}
      <div className="modal-box modal-box-safe flex w-[30rem] max-w-[92vw] flex-col gap-3">
        <div className="flex shrink-0 items-center justify-between">
          <h3 className="text-base font-semibold">{tr("refSidebar.stashChanges")}</h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("browseSpreadsheetView.close")}
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <label className="flex shrink-0 flex-col gap-1 text-sm">
          {tr("stashCreateModal.messageOptional")}
          <input
            type="text"
            autoFocus
            className="input input-sm input-bordered"
            placeholder="stash message"
            value={message}
            disabled={busy}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>

        <label className="flex shrink-0 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="toggle toggle-sm"
            checked={includeUntracked}
            disabled={busy}
            onChange={(e) => setIncludeUntracked(e.target.checked)}
          />
          {tr("stashCreateModal.includeUntrackedFilesU")}
        </label>

        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="text-xs font-semibold opacity-70">
            {tr("stashCreateModal.files")}{checkedPaths.length}/{rows.length})
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              className="btn btn-xs btn-outline"
              disabled={busy || rows.length === 0}
              onClick={checkAll}
            >
              {tr("macroDiffView.all")}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-outline"
              disabled={busy || rows.length === 0}
              onClick={checkChangesOnly}
            >
              {tr("macroDiffView.changesOnly")}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-outline"
              disabled={busy || checked.size === 0}
              onClick={clearAll}
            >
              {tr("branchDiffModal.clear")}
            </button>
          </div>
        </div>

        <div className="flex min-h-[3rem] flex-1 flex-col gap-0.5 overflow-y-auto rounded-md border border-base-300 p-1">
          {rows.length === 0 && <p className="px-2 py-1 text-xs opacity-50">{tr("branchDiffModal.noChanges")}</p>}
          {rows.map((row) => (
            <label
              key={row.path}
              className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs hover:bg-base-content/10"
            >
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={checked.has(row.path)}
                disabled={busy}
                onChange={() => toggle(row.path)}
              />
              <span className="flex-1 truncate font-mono" title={row.path}>
                {row.path}
              </span>
              {row.untracked && (
                <span className="badge badge-xs badge-outline shrink-0">untracked</span>
              )}
              {row.staged && <span className="badge badge-xs badge-outline shrink-0">staged</span>}
            </label>
          ))}
        </div>

        {checkedPaths.length === 0 && (
          <p className="shrink-0 text-xs opacity-60">{tr("stashCreateModal.selectAtLeastOneFileTo")}</p>
        )}

        {/* 全部選択なら pathspec を使わないので件数の制約が無い、と明示する。 */}
        {allChecked && (
          <p className="shrink-0 text-xs opacity-60">
            {tr("stashCreateModal.selectingAllFilesStashingWithoutPassing")}
          </p>
        )}

        {/* 一部選択が大量だと git 側のコマンドライン長上限（Windows 約32KB）に当たる。
            git は pathspec を内部で引数として渡し直すため、標準入力から渡しても回避できない。
            先に気づけるよう、閾値を超えたら「全部」を促す。 */}
        {!allChecked && checkedPaths.length > MANY_PATHS_WARNING && (
          <p className="shrink-0 text-xs text-warning">
            {checkedPaths.length} {tr("stashCreateModal.selectedThisMayExceedGitLimits")}
          </p>
        )}

        <div className="mt-1 flex shrink-0 justify-end gap-2">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            {tr("confirmDialog.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy || checkedPaths.length === 0}
            onClick={submit}
          >
            {tr("stashCreateModal.confirm")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}

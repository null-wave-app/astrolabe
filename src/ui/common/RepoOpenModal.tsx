import { tr } from "../../lib/i18n";
import type { OpenWorkspace } from "../hooks/useOpenWorkspace";
import { tabKind, tabLabels, tabPath } from "../../lib/workspaceTab";
import { useEffect, useMemo, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { describeCloneEvent, formatCloneProgressLabel, type CloneEvent } from "../../domain/clone";
import { isGitError, type GitError } from "../../domain/errors";
import { basename, joinPath, repoNameFromUrl } from "../../lib/path";
import { resolveWebTarget } from "../../lib/remoteUrl";
import { useStickToBottom } from "../../lib/stickyScroll";
import type { CloneOptions } from "../../services";
import { workspace } from "../../services";
import { pushRecentRepo } from "../../store/recentRepos";
import { useAppStore } from "../../store/app";
import { useOpenRepo } from "../hooks/useOpenRepo";

type ModalTab = "open" | "clone" | "create";

/** 経過秒数を `mm:ss` 表示へ整形する純粋関数。 */
function formatElapsed(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const TABS: { id: ModalTab; label: string }[] = [
  { id: "open", label: tr("gitSettingsTab.open") },
  { id: "clone", label: tr("gitActivity.clone") },
  { id: "create", label: tr("repoOpenModal.createNew") },
];

/**
 * §1 バグ2: クローン実行中にモーダルを閉じても（＝ CloneTab がアンマウントされても）
 * clone_with_progress を継続させ、再度クローンタブを開いた時に進捗を再表示（reattach）
 * できるようにする。そのため Channel の受信ハンドリングを CloneTab コンポーネントの
 * ローカル state ではなく、コンポーネントのライフサイクルに縛られないこのモジュール
 * 関数で行い、結果は Zustand ストア（store/app.ts の clone* フィールド）へ書き込む。
 * CloneTab は毎回ストアを読むだけなので、閉じて開き直しても同じ状態が見える。
 *
 * ユーザーが明示的にキャンセルしたかどうかは、Channel の onmessage クロージャが
 * 呼ばれるたびに最新値を見る必要がある（stale closure 対策）ため、モジュール変数で持つ。
 */
let cloneCancelledByUser = false;

function reportGitError(error: unknown): void {
  const gitError: GitError = isGitError(error)
    ? error
    : { kind: "unknown", message: error instanceof Error ? error.message : String(error) };
  useAppStore.getState().setLastError(gitError);
}

async function runCloneSession(opts: CloneOptions): Promise<void> {
  const store = useAppStore.getState();
  if (store.cloneRunning) return; // 二重起動防止（UI 側でも submit ボタンを無効化している）。

  cloneCancelledByUser = false;
  store.startCloneSession(opts.path);

  const channel = new Channel<CloneEvent>();
  channel.onmessage = (event) => {
    const actions = useAppStore.getState();
    if (event.type === "progress") {
      actions.setCloneProgress(event);
    } else if (event.type === "log") {
      actions.appendCloneLog(describeCloneEvent(event));
    } else if (event.type === "done") {
      actions.appendCloneLog(describeCloneEvent(event));
      if (event.success) {
        void (async () => {
          try {
            const info = await workspace.openRepo(opts.path);
            useAppStore.getState().setRepoPath(info.path);
            pushRecentRepo(info.path);
            // クローン元 remote から web ホストマッピングを best-effort で自動登録（サイレント）。
            void resolveWebTarget(opts.url, (url) => workspace.probeUrl(url)).catch(() => {});
          } catch (err) {
            // クローン自体は成功したがリポジトリを開く段で失敗：共有バナー（GitErrorBanner）で表示。
            reportGitError(err);
          } finally {
            useAppStore.getState().finishCloneSession({ success: true });
          }
        })();
      } else {
        useAppStore.getState().finishCloneSession({
          success: false,
          message: cloneCancelledByUser
            ? undefined
            : tr("repoOpenModal.cloneFailedCheckTheLogBelow"),
        });
      }
    }
  };

  try {
    await invoke("clone_with_progress", { opts, onEvent: channel });
  } catch (err) {
    const message = isGitError(err) ? err.message : String(err);
    const actions = useAppStore.getState();
    actions.appendCloneLog(message);
    actions.finishCloneSession({ success: false, message });
  }
}

async function cancelCloneSession(): Promise<void> {
  const store = useAppStore.getState();
  if (!store.cloneRunning || store.cloneCancelling) return;
  cloneCancelledByUser = true;
  store.setCloneCancelling(true);
  try {
    await workspace.cancelClone();
  } catch {
    // キャンセル要求自体が失敗しても、後続の Done{success:false} で
    // cloneRunning/cloneCancelling は解除される想定だが、念のため握りつぶす。
  }
}

/** 開く: 手動パス入力 + フォルダピッカー + 検索絞り込み付きの最近開いた項目一覧。 */
function OpenTab({ onClose, onOpenPath }: { onClose: () => void; onOpenPath: OpenWorkspace }) {
  const { recentRepos, isOpening } = useOpenRepo();
  const [pathInput, setPathInput] = useState("");
  const [recentFilter, setRecentFilter] = useState("");
  const [busy, setBusy] = useState(false);
  // ↑↓ で動かす選択位置と、開いた直後にフォーカスする検索欄。
  const [activeIndex, setActiveIndex] = useState(0);
  const recentFilterRef = useRef<HTMLInputElement | null>(null);
  const recentListRef = useRef<HTMLUListElement | null>(null);

  const [asFolder, setAsFolder] = useState(false);
  const [openError, setOpenError] = useState(false);
  const openRecent = async (path: string, forceFolder = false) => {
    setBusy(true);
    setOpenError(false);
    try {
      const opened = await onOpenPath(path, forceFolder ? "folder" : "auto");
      if (opened) onClose();
      else setOpenError(true);
    } catch (error) {
      reportGitError(error);
      setOpenError(true);
    } finally {
      setBusy(false);
    }
  };

  const pick = async (directory: boolean) => {
    const selected = await openDialog({ directory, multiple: false });
    if (typeof selected === "string") await openRecent(selected, directory && asFolder);
  };

  const submitManualPath = (e: React.FormEvent) => {
    e.preventDefault();
    const path = pathInput.trim().replace(/^"(.*)"$/, "$1");
    if (path) void openRecent(path, asFolder);
  };

  const disabled = busy || isOpening;

  // Ctrl+O / + ボタンで開いた直後は「最近開いた項目」を探すのが主目的なので、
  // 手動パス入力ではなくこの検索欄にフォーカスする。
  useEffect(() => {
    recentFilterRef.current?.focus();
  }, []);

  const filteredRecentRepos = useMemo(() => {
    const q = recentFilter.trim().toLowerCase();
    if (q.length === 0) return recentRepos;
    return recentRepos.filter(
      (path) => path.toLowerCase().includes(q) || basename(path).toLowerCase().includes(q),
    );
  }, [recentRepos, recentFilter]);

  // 絞り込みが変わったら先頭に戻す（消えた行を選び続けないため）。
  useEffect(() => {
    setActiveIndex(0);
  }, [recentFilter]);

  // 選択行を見える位置に保つ。
  useEffect(() => {
    const el = recentListRef.current?.querySelector<HTMLElement>(`[data-recent-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, filteredRecentRepos]);

  /**
   * 検索欄でのキー操作。↑↓ で一覧の選択を動かし、Enter で開く。
   * 一覧に候補がある間は Enter を一覧の選択に使う（検索欄で Enter を押したら
   * 「今選んでいるものを開く」のが自然なため）。
   */
  const onRecentFilterKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (filteredRecentRepos.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, filteredRecentRepos.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const path = filteredRecentRepos[activeIndex];
      if (path && !disabled) void openRecent(path);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <form className="flex items-center gap-2" onSubmit={submitManualPath}>
        <input
          type="text"
          className="input input-sm input-bordered field-radius-cap w-full min-w-0 flex-1"
          placeholder={tr("repoOpenModal.folderOrFilePath")}
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          disabled={disabled}
        />
        <button type="submit" className="btn btn-sm btn-outline" disabled={disabled || pathInput.trim().length === 0}>
          {tr("gitSettingsTab.open")}
        </button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => void pick(true)}>{tr("repoOpenModal.openFolder")}</button>
        <button type="button" className="btn btn-outline btn-sm" disabled={disabled} onClick={() => void pick(false)}>{tr("repoOpenModal.openFile")}</button>
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" className="checkbox checkbox-xs" checked={asFolder}
            onChange={(e) => setAsFolder(e.currentTarget.checked)} />
          {tr("repoOpenModal.openAsAFolderEvenIf")}
        </label>
        <p className="w-full text-xs opacity-65">{tr("repoOpenModal.gitRootsOpenAsRepositoriesYou")}</p>
        {openError && <p role="alert" className="text-xs text-error">{tr("repoOpenModal.couldNotOpenCheckTheLocation")}</p>}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1.5">
        <div className="text-xs opacity-60">{tr("repoOpenModal.recentlyOpenedItems")}</div>
        <input
          ref={recentFilterRef}
          type="text"
          className="input input-sm input-bordered field-radius-cap w-full"
          placeholder={tr("repoOpenModal.searchRecentlyOpenedItemsSelectEnter")}
          value={recentFilter}
          onChange={(e) => setRecentFilter(e.target.value)}
          onKeyDown={onRecentFilterKeyDown}
        />
        {filteredRecentRepos.length === 0 ? (
          <p className="text-xs opacity-50">
            {recentRepos.length === 0 ? tr("repoOpenModal.noneYet") : tr("repoOpenModal.noMatchingItems")}
          </p>
        ) : (
          <ul
            ref={recentListRef}
            className="menu menu-sm max-h-56 w-full flex-nowrap overflow-y-auto rounded-md bg-base-200 p-1"
          >
            {filteredRecentRepos.map((path, i) => (
              <li key={path} className="w-full">
                <button
                  type="button"
                  data-recent-index={i}
                  disabled={disabled}
                  onClick={() => openRecent(path)}
                  onMouseMove={() => setActiveIndex(i)}
                  title={tabPath(path)}
                  className={`flex w-full flex-col items-start gap-0 ${
                    i === activeIndex ? "row-selected" : ""
                  }`}
                >
                  <span className="flex w-full gap-2"><span className="flex-1 truncate font-medium">{basename(tabPath(path))}</span><span className="text-xs opacity-60">{tabLabels[tabKind(path)]}</span></span>
                  <span className="w-full truncate text-xs opacity-50">{tabPath(path)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * クローン: URL + 親フォルダ + リポジトリ名(自動導出/編集可) + sparse/shallow/recursive オプション。
 *
 * §12 のターミナルパネル（terminal.rs の `run_command` + `TerminalEvent` Channel）と同じ
 * パターンで `clone_with_progress` をストリーミング実行する。進捗（`CloneEvent::Progress`）は
 * プログレスバー + ラベルへ、パースできなかった行（`Log`）はそのまま生ログ欄へ流す。
 *
 * §1 バグ2: 実行中の状態（進捗/ログ/経過時間/エラー）はこのコンポーネントの useState では
 * なく Zustand ストア（runCloneSession/store/app.ts）に持たせている。モーダルを閉じて
 * このコンポーネントがアンマウントされてもクローン自体（invoke + Channel）は継続し、
 * 再度クローンタブを開けばストアから同じ進捗が読み直される（reattach）。フォームの
 * 入力欄（URL 等）だけはこのコンポーネント固有のローカル state のままでよい
 * （実行中は disabled になり、再オープン時に空でも支障はない）。
 */
function CloneTab({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [parentDir, setParentDir] = useState("");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [sparse, setSparse] = useState(false);
  const [shallowEnabled, setShallowEnabled] = useState(false);
  const [depth, setDepth] = useState(1);
  const [recursive, setRecursive] = useState(false);

  const cloneRunning = useAppStore((s) => s.cloneRunning);
  const cloneCancelling = useAppStore((s) => s.cloneCancelling);
  const progress = useAppStore((s) => s.cloneProgress);
  const logLines = useAppStore((s) => s.cloneLogLines);
  const errorMessage = useAppStore((s) => s.cloneErrorMessage);
  const cloneStartedAt = useAppStore((s) => s.cloneStartedAt);
  const cloneDestinationPathInStore = useAppStore((s) => s.cloneDestinationPath);

  const [elapsedSec, setElapsedSec] = useState(0);
  const { ref: logRef, onScroll: onLogScroll, scrollToBottom: scrollLogToBottom } =
    useStickToBottom<HTMLDivElement>(logLines);

  // URL からリポジトリ名を自動導出。ユーザーが名前を手で編集したら追従を止める。
  useEffect(() => {
    if (nameEdited) return;
    setName(repoNameFromUrl(url));
  }, [url, nameEdited]);

  // 経過秒数: startedAt はストアに残っているので、モーダルを閉じて再度開いても
  // （＝このコンポーネントが作り直されても）正しい経過時間から再開できる。
  useEffect(() => {
    if (!cloneRunning || cloneStartedAt === null) return;
    const update = () => setElapsedSec(Math.floor((Date.now() - cloneStartedAt) / 1000));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [cloneRunning, cloneStartedAt]);

  // クローンが実行中→完了（成功）へ遷移するのをこのコンポーネントが「見ていた」場合だけ
  // モーダルを自動で閉じる。再オープン時（既に完了済み＝遷移を見ていない）は閉じない。
  const prevRunningRef = useRef(cloneRunning);
  useEffect(() => {
    if (prevRunningRef.current && !cloneRunning && !errorMessage) {
      onClose();
    }
    prevRunningRef.current = cloneRunning;
  }, [cloneRunning, errorMessage, onClose]);

  const destinationPath = useMemo(
    () => (parentDir && name ? joinPath(parentDir, name) : ""),
    [parentDir, name],
  );
  // reattach 直後（フォームが空の新しいコンポーネントインスタンス）でも「→ 送り先」を
  // 表示できるよう、フォームから未算出ならストアの実行中セッションの送り先で補う。
  const displayDestinationPath = destinationPath || (cloneRunning ? cloneDestinationPathInStore ?? "" : "");

  const pickParentFolder = async () => {
    const selected = await openDialog({ directory: true });
    if (typeof selected === "string") setParentDir(selected);
  };

  const canSubmit = url.trim().length > 0 && parentDir.length > 0 && name.trim().length > 0;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || cloneRunning) return;

    const opts: CloneOptions = {
      url: url.trim(),
      path: destinationPath,
      sparse: sparse || undefined,
      depth: shallowEnabled ? depth : undefined,
      recursive: recursive || undefined,
    };

    scrollLogToBottom();
    void runCloneSession(opts);
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={submit}>
      <label className="flex flex-col gap-1 text-sm">
        <span>URL</span>
        <input
          type="text"
          className="input input-sm input-bordered"
          placeholder="https://github.com/user/repo.git"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={cloneRunning}
          autoFocus
        />
      </label>

      <div className="flex items-end gap-2">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          <span>{tr("repoOpenModal.parentFolder")}</span>
          <div className="flex items-center gap-2">
            <input
              type="text"
              className="input input-sm input-bordered flex-1"
              value={parentDir}
              readOnly
              placeholder={tr("repoOpenModal.noneSelected")}
            />
            <button
              type="button"
              className="btn btn-sm btn-outline shrink-0"
              onClick={pickParentFolder}
              disabled={cloneRunning}
            >
              {tr("repoOpenModal.selectParentFolder")}
            </button>
          </div>
        </label>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span>{tr("repoOpenModal.repositoryName")}</span>
        <input
          type="text"
          className="input input-sm input-bordered"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameEdited(true);
          }}
          disabled={cloneRunning}
        />
      </label>

      {displayDestinationPath && (
        <p className="truncate text-xs opacity-60">→ {displayDestinationPath}</p>
      )}

      <div className="flex flex-col gap-2 rounded-md bg-base-200 p-3 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={sparse}
            onChange={(e) => setSparse(e.target.checked)}
            disabled={cloneRunning}
          />
          sparse checkout
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={shallowEnabled}
            onChange={(e) => setShallowEnabled(e.target.checked)}
            disabled={cloneRunning}
          />
          shallow (depth)
          <input
            type="number"
            min={1}
            className="input input-xs input-bordered w-16"
            value={depth}
            onChange={(e) => setDepth(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
            disabled={cloneRunning || !shallowEnabled}
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={recursive}
            onChange={(e) => setRecursive(e.target.checked)}
            disabled={cloneRunning}
          />
          {tr("repoOpenModal.cloneSubmodulesRecursively")}
        </label>
      </div>

      {cloneRunning && (
        <div className="flex flex-col gap-1.5">
          <progress
            className="progress progress-primary w-full"
            value={progress?.percent ?? 0}
            max={100}
          />
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 flex-1 truncate text-xs opacity-70">
              {progress ? formatCloneProgressLabel(progress) : tr("repoOpenModal.startingClone")}
            </p>
            <span className="shrink-0 text-xs tabular-nums opacity-60">{tr("repoOpenModal.elapsed")} {formatElapsed(elapsedSec)}</span>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-error btn-xs self-end"
            onClick={() => void cancelCloneSession()}
            disabled={cloneCancelling}
          >
            {cloneCancelling ? tr("repoOpenModal.canceling") : tr("confirmDialog.cancel")}
          </button>
        </div>
      )}

      {errorMessage && <p className="text-xs text-error">{errorMessage}</p>}

      {(cloneRunning || logLines.length > 0) && (
        <div
          ref={logRef}
          onScroll={onLogScroll}
          className="max-h-32 min-h-16 overflow-y-auto rounded-md bg-base-300/40 p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all"
        >
          {logLines.length === 0 ? (
            <span className="opacity-50">{tr("repoOpenModal.gitOutputWillAppearHere")}</span>
          ) : (
            logLines.map((line, i) => <div key={i}>{line}</div>)
          )}
        </div>
      )}

      <button type="submit" className="btn btn-primary btn-sm self-end" disabled={!canSubmit || cloneRunning}>
        {cloneRunning ? tr("repoOpenModal.cloning") : tr("gitActivity.clone")}
      </button>
    </form>
  );
}

/** 新規作成: フォルダを選ぶだけ。選んだフォルダ自体が新リポジトリになる（名前の再入力はさせない）。 */
function CreateTab({ onClose, onOpenPath }: { onClose: () => void; onOpenPath: OpenWorkspace }) {
  const [selectedPath, setSelectedPath] = useState("");
  const [busy, setBusy] = useState(false);

  const pickFolder = async () => {
    const selected = await openDialog({ directory: true });
    if (typeof selected === "string") setSelectedPath(selected);
  };

  const submit = async () => {
    if (!selectedPath) return;
    setBusy(true);
    try {
      if (await onOpenPath(selectedPath, "create")) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm opacity-70">
        {tr("repoOpenModal.chooseAFolderForTheNew")}
      </p>
      <button
        type="button"
        className="btn btn-outline btn-sm self-start"
        onClick={pickFolder}
        disabled={busy}
      >
        {tr("repoOpenModal.selectFolder")}
      </button>
      {selectedPath && (
        <p className="truncate rounded-md bg-base-200 px-3 py-2 text-sm" title={selectedPath}>
          {selectedPath}
        </p>
      )}
      <button
        type="button"
        className="btn btn-primary btn-sm self-end"
        disabled={!selectedPath || busy}
        onClick={submit}
      >
        {busy ? tr("repoOpenModal.creating") : tr("gitOpsToolbar.create")}
      </button>
    </div>
  );
}

/** 「+」から開く、リポジトリを増やすための統合モーダル（開く/クローン/新規作成）。 */
export function RepoOpenModal({ open, onClose, onOpenPath }: { open: boolean; onClose: () => void; onOpenPath: OpenWorkspace }) {
  const [tab, setTab] = useState<ModalTab>("open");

  // Ctrl+PageUp/Down（Alt+[ / Alt+]）でのタブ切替。App がカウンタを増やし、ここが受ける。
  const cycleRequest = useAppStore((s) => s.repoOpenTabCycleRequest);
  const lastCycleRef = useRef(0);
  useEffect(() => {
    if (!open) return;
    if (cycleRequest.nonce === 0 || cycleRequest.nonce === lastCycleRef.current) return;
    lastCycleRef.current = cycleRequest.nonce;
    setTab((prev) => {
      const idx = TABS.findIndex((t) => t.id === prev);
      // 端では止める（循環しない）。左右キーの意味と揃える。
      const next = Math.min(
        TABS.length - 1,
        Math.max(0, (idx < 0 ? 0 : idx) + cycleRequest.delta),
      );
      return TABS[next].id;
    });
  }, [open, cycleRequest]);

  // 開く→閉じる→再び開く、というモーダルのライフサイクルでだけ初期タブへ戻す。
  // onClose は親がインライン関数で渡すことがあり、親の再描画で参照が変わるたびに
  // ここまで再実行すると、クローンタブでOSのフォルダダイアログを閉じた直後に
  // 「開く」タブへ戻って入力（親フォルダを含む）が消える。
  useEffect(() => {
    if (open) setTab("open");
  }, [open]);

  // Escape のハンドラだけは最新の onClose を参照するため、参照変更時に更新する。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="modal modal-open" role="dialog">
      {/* 高さを固定（`h-*` + `max-h-*`）することで、タブ切り替えや進捗表示の有無で
          コンテンツの高さが変わってもモーダル全体（＝タブ位置）が動かないようにする。
          可変なのは下の `overflow-y-auto` なコンテンツ領域だけ。 */}
      <div className="modal-box flex h-[38rem] max-h-[80vh] w-[36rem] max-w-[92vw] flex-col overflow-hidden">
        <div className="mb-3 shrink-0 flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("repoOpenModal.openWorkspace")}</h3>
          <button type="button" className="btn btn-circle btn-xs btn-ghost" aria-label={tr("browseSpreadsheetView.close")} onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="mb-3 shrink-0 rounded-t-lg bg-base-300/30 px-1 pt-1">
          <div role="tablist" className="tabs tabs-lift w-full">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`tab flex-1 font-medium transition-colors ${
                  tab === t.id
                    ? "tab-active text-primary [--tab-border-color:var(--color-primary)]"
                    : "text-base-content/55 hover:text-base-content"
                }`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-0.5">
          {tab === "open" && <OpenTab onClose={onClose} onOpenPath={onOpenPath} />}
          {tab === "clone" && <CloneTab onClose={onClose} />}
          {tab === "create" && <CreateTab onClose={onClose} onOpenPath={onOpenPath} />}
        </div>
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}

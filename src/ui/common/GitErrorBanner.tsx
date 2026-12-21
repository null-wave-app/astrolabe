import { tr } from "../../lib/i18n";
import { localizeGitError } from "../../lib/localizeGitError";
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { useAppStore } from "../../store/app";
import { workspace } from "../../services";
import { useGitErrorHandler } from "../hooks/useGitError";
import { ErrorDetailModal } from "./ErrorDetailModal";
import { openUrl } from "@tauri-apps/plugin-opener";

/** action.id が addKnownHost 系かどうか（"addKnownHost" または "addKnownHost:<host>"）。 */
function isAddKnownHostAction(id: string): boolean {
  return id === "addKnownHost" || id.startsWith("addKnownHost:");
}

/** "addKnownHost:example.com" → "example.com"。抽出できない/裸の id なら "" を返す。 */
function extractHost(id: string): string {
  return id.split(":").slice(1).join(":");
}

/**
 * §17 翻訳層の最小 UX。GitError.message を平易な文言として出し、
 * actions があればボタンとして並べる。
 * addKnownHost 系のアクションのみ実処理を配線済み（ssh-keyscan → known_hosts 追加）。
 * それ以外の action は従来通りバナーを閉じるだけのプレースホルダ。
 * 生の stderr（raw）は「詳細」ボタン → モーダルに退避してバナーを簡潔に保つ。
 */
export function GitErrorBanner() {
  const lastError = useAppStore((s) => s.lastError);
  const setLastError = useAppStore((s) => s.setLastError);
  const [detailOpen, setDetailOpen] = useState(false);
  // addKnownHost 用のローカル state（store には積まない）。
  const [hostInputFor, setHostInputFor] = useState<string | null>(null);
  const [manualHost, setManualHost] = useState("");
  const [successNote, setSuccessNote] = useState<string | null>(null);
  // index.lock 削除は破壊的なので 2 段階確認。エラーが差し替わったらリセットする。
  const [confirmLock, setConfirmLock] = useState(false);
  const onError = useGitErrorHandler();
  const displayError = lastError ? localizeGitError(lastError) : null;

  const addKnownHostMutation = useMutation({
    mutationFn: (host: string) => workspace.addKnownHost(host),
    onSuccess: () => {
      setHostInputFor(null);
      setManualHost("");
      setLastError(null);
      setSuccessNote(tr("gitErrorBanner.addedToKnownHostsTryThe"));
    },
    onError,
  });

  const removeIndexLockMutation = useMutation({
    mutationFn: () => workspace.removeIndexLock(),
    onSuccess: () => {
      setConfirmLock(false);
      setLastError(null);
      setSuccessNote(tr("gitErrorBanner.theLockFileWasDeletedTry"));
    },
    onError,
  });

  useEffect(() => {
    setConfirmLock(false);
  }, [lastError]);

  // 成功メッセージは数秒で自動的に消す（バナーが閉じた後の一時的な通知なので）。
  useEffect(() => {
    if (!successNote) return;
    const timer = setTimeout(() => setSuccessNote(null), 5000);
    return () => clearTimeout(timer);
  }, [successNote]);

  if (!lastError) {
    if (!successNote) return null;
    return (
      <div className="alert alert-success mx-2 mt-2 items-center gap-2 rounded-lg text-sm">
        <span>{successNote}</span>
      </div>
    );
  }

  return (
    <>
      <div className="alert alert-error mx-2 mt-2 items-start gap-2 rounded-lg text-sm">
        {/* 閉じるボタンは左端固定（メッセージ高さ/アクション数に依らず常に同じ位置）。 */}
        <button
          type="button"
          aria-label={tr("browseSpreadsheetView.close")}
          title={tr("browseSpreadsheetView.close")}
          className="btn btn-circle btn-xs btn-neutral shrink-0"
          onClick={() => setLastError(null)}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>

        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-semibold">{displayError?.message}</span>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {displayError?.actions?.map((action) => {
              if (action.id === "installGit") {
                return (
                  <button
                    key={action.id}
                    type="button"
                    className="btn btn-xs btn-primary"
                    title={tr("gitErrorBanner.openTheOfficialGitForWindows")}
                    onClick={() => void openUrl("https://git-scm.com/download/win")}
                  >
                    {action.label}
                  </button>
                );
              }
              if (action.id === "removeIndexLock") {
                const pending = removeIndexLockMutation.isPending;
                if (confirmLock) {
                  return (
                    <span key={action.id} className="flex items-center gap-1">
                      <span className="text-xs opacity-80">
                        {tr("gitErrorBanner.haveYouConfirmedNoOtherGit")}
                      </span>
                      <button
                        type="button"
                        className="btn btn-xs btn-error"
                        disabled={pending}
                        onClick={() => removeIndexLockMutation.mutate()}
                      >
                        {pending && <span className="loading loading-spinner loading-xs" />}
                        {tr("gitErrorBanner.deleteAndRetry")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        disabled={pending}
                        onClick={() => setConfirmLock(false)}
                      >
                        {tr("gitErrorBanner.cancel")}
                      </button>
                    </span>
                  );
                }
                return (
                  <button
                    key={action.id}
                    type="button"
                    className="btn btn-xs btn-warning"
                    title={tr("gitErrorBanner.makeSureNoOtherGitOperation")}
                    onClick={() => setConfirmLock(true)}
                  >
                    {action.label}
                  </button>
                );
              }

              if (!isAddKnownHostAction(action.id)) {
                return (
                  <button
                    key={action.id}
                    type="button"
                    className="btn btn-xs btn-neutral"
                    title={tr("gitErrorBanner.thisActionIsNotImplementedPlaceholder")}
                    onClick={() => setLastError(null)}
                  >
                    {action.label}
                  </button>
                );
              }

              const host = extractHost(action.id);
              const pending = addKnownHostMutation.isPending;

              if (host) {
                return (
                  <button
                    key={action.id}
                    type="button"
                    className="btn btn-xs btn-neutral"
                    disabled={pending}
                    title={tr("gitErrorBanner.addToKnownHostsWithSsh", host)}
                    onClick={() => addKnownHostMutation.mutate(host)}
                  >
                    {pending && <span className="loading loading-spinner loading-xs" />}
                    {action.label}
                  </button>
                );
              }

              // host をアクション id から抽出できなかった場合、手入力を促す。
              if (hostInputFor === action.id) {
                return (
                  <span key={action.id} className="flex items-center gap-1">
                    <input
                      type="text"
                      className="input input-bordered input-xs w-40"
                      placeholder={tr("gitErrorBanner.hostEGGithubCom")}
                      value={manualHost}
                      disabled={pending}
                      autoFocus
                      onChange={(e) => setManualHost(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && manualHost.trim()) {
                          addKnownHostMutation.mutate(manualHost.trim());
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-xs btn-neutral"
                      disabled={pending || !manualHost.trim()}
                      onClick={() => addKnownHostMutation.mutate(manualHost.trim())}
                    >
                      {pending && <span className="loading loading-spinner loading-xs" />}
                      {tr("gitErrorBanner.add")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      disabled={pending}
                      onClick={() => {
                        setHostInputFor(null);
                        setManualHost("");
                      }}
                    >
                      {tr("confirmDialog.cancel")}
                    </button>
                  </span>
                );
              }

              return (
                <button
                  key={action.id}
                  type="button"
                  className="btn btn-xs btn-neutral"
                  onClick={() => setHostInputFor(action.id)}
                >
                  {action.label}
                </button>
              );
            })}
            {lastError.raw && (
              <button
                type="button"
                className="btn btn-xs btn-neutral btn-outline"
                onClick={() => setDetailOpen(true)}
              >
                {lastError.raw.includes("対象パス（全") ? tr("gitErrorBanner.showTargetPath") : tr("gitErrorBanner.details")}
              </button>
            )}
          </div>
        </div>
      </div>

      {detailOpen && lastError.raw && (
        <ErrorDetailModal raw={lastError.raw} onClose={() => setDetailOpen(false)} />
      )}
    </>
  );
}

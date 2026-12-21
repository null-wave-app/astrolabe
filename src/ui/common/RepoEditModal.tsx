import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { ConfigEntry, ConfigScope } from "../../domain/types";
import type { FileContent } from "../../domain/diff";
import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries } from "../hooks/queries";
import { RawFileEditorCard } from "./RawFileEditorCard";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * このリポジトリ固有の生テキスト編集モーダル（#2）。「このリポジトリの設定」
 * （RepoSettingsModal）の「編集」ボタン群から開く。
 *
 * 3 つのサブタブ:
 *   config    … 有効値ビュー（key×scope と最終的に効いている値）＋ [local] [global] [system]
 *               スコープ切替つきの生テキスト編集。有効値の表で system/global が競合を
 *               起こしていることに気づいたその場で、そのスコープを直接編集できる。
 *   ignore    … リポジトリ直下 `.gitignore`
 *   attribute … リポジトリ直下 `.gitattributes`
 *
 * ignore/attribute は普通の作業ツリー上ファイルなので既存の fileContent/writeFile を使い、
 * 新規バックエンドは要らない。config は read_config_file/write_config_file(scope) と
 * config_entries（有効値ビュー）を使う（⚙ 設定モーダルの Git タブの「詳細」と同じ
 * RawFileEditorCard を共有）。local はこのリポジトリ限定だが、global/system はここから
 * 編集してもアプリ全体（全リポジトリ）に効く点に注意。system は writable=false のとき
 * 読み取り専用になる。
 *
 * SshConfigEditModal と同様、親モーダル（RepoSettingsModal）の transform から逃がすため
 * body 直下へ createPortal し、z を上げて親より前面に出す。
 */

export type RepoEditTab = "config" | "ignore" | "attribute";

const TABS: { id: RepoEditTab; label: string }[] = [
  { id: "config", label: "config" },
  { id: "ignore", label: "ignore" },
  { id: "attribute", label: "attribute" },
];

function repoName(path: string | null): string {
  if (!path) return tr("repoEditModal.notOpen");
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

export function RepoEditModal({
  open,
  initialTab = "config",
  onClose,
}: {
  open: boolean;
  initialTab?: RepoEditTab;
  onClose: () => void;
}) {
  const repoPath = useAppStore((s) => s.repoPath);
  const [tab, setTab] = useState<RepoEditTab>(initialTab);
  const [dirty, setDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<RepoEditTab | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  // 開くたびに呼び出し側が指定した初期タブへ戻す。
  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setDirty(false);
      setPendingTab(null);
      setConfirmClose(false);
    }
  }, [open, initialTab]);

  // Escape で閉じる（capture + stopImmediatePropagation で親モーダルの window リスナーに
  // 伝播させない。SshConfigEditModal と同じ理由）。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      requestClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dirty]);

  if (!open) return null;

  const requestTabChange = (next: RepoEditTab) => {
    if (next === tab) return;
    if (dirty) {
      setPendingTab(next);
      return;
    }
    setTab(next);
  };

  const applyTabChange = (next: RepoEditTab) => {
    setTab(next);
    setDirty(false);
    setPendingTab(null);
  };

  const requestClose = () => {
    if (dirty) {
      setConfirmClose(true);
      return;
    }
    onClose();
  };

  return createPortal(
    <div className="modal modal-open z-[1200]" role="dialog">
      <div className="modal-box flex h-[90vh] max-h-[90vh] w-[70rem] max-w-[95vw] flex-col overflow-visible p-0">
        {/* ヘッダ: 対象リポジトリを明示。 */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate opacity-80" title={repoPath ?? undefined}>
            {tr("repoEditModal.target")} <span className="font-semibold">{repoName(repoPath)}</span>
            {repoPath && <span className="opacity-60"> （{repoPath}）</span>}
          </span>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-neutral"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            onClick={requestClose}
          >
            ✕
          </button>
        </div>

        {/* サブタブ。 */}
        <div className="shrink-0 border-b border-base-300 px-3 py-2">
          <div role="tablist" className="tabs tabs-box w-fit">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                className={`tab tab-sm ${tab === t.id ? "tab-active" : ""}`}
                onClick={() => requestTabChange(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* 本体。 */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
          {!repoPath ? (
            <p className="p-4 text-sm opacity-70">{tr("repoEditModal.openARepositoryFirst")}</p>
          ) : tab === "config" ? (
            <ConfigTab repoPath={repoPath} onDirtyChange={setDirty} />
          ) : tab === "ignore" ? (
            <RepoRawFileEditor
              repoPath={repoPath}
              fileName=".gitignore"
              helper={tr("repoEditModal.editTheGitignoreAtTheRepository")}
              onDirtyChange={setDirty}
            />
          ) : (
            <RepoRawFileEditor
              repoPath={repoPath}
              fileName=".gitattributes"
              helper={tr("repoEditModal.directlyEditsGitattributesAtTheRepository")}
              onDirtyChange={setDirty}
            />
          )}
        </div>
      </div>

      <div
        className="modal-backdrop"
        onClick={(e) => {
          e.stopPropagation();
          requestClose();
        }}
      />

      {pendingTab && (
        <ConfirmDialog
          title={tr("gitSettingsTab.discardUnsavedChanges")}
          message={tr("repoEditModal.discardUnsavedChangesAndSwitchTabs")}
          confirmLabel={tr("gitSettingsTab.discardAndSwitch")}
          danger
          onConfirm={() => applyTabChange(pendingTab)}
          onCancel={() => setPendingTab(null)}
        />
      )}
      {confirmClose && (
        <ConfirmDialog
          title={tr("gitSettingsTab.discardUnsavedChanges")}
          message={tr("repoEditModal.yourEditsHaveNotBeenSaved")}
          confirmLabel={tr("repoEditModal.discardAndClose")}
          danger
          onConfirm={() => {
            setConfirmClose(false);
            setDirty(false);
            onClose();
          }}
          onCancel={() => setConfirmClose(false)}
        />
      )}
    </div>,
    document.body,
  );
}

const CONFIG_SCOPES: { id: ConfigScope; label: string }[] = [
  { id: "local", label: "local" },
  { id: "global", label: "global" },
  { id: "system", label: "system" },
];

const CONFIG_SCOPE_HELP: Record<ConfigScope, string> = {
  local: tr("repoEditModal.editGitConfigForThisRepository"),
  global: tr("repoEditModal.editTheGlobalConfigSharedBy"),
  system: tr("repoEditModal.directlyEditsTheSystemWideSystem"),
};

/** config サブタブ: 有効値ビュー（表＋検索）＋ [local][global][system] スコープ切替の生テキスト編集。 */
function ConfigTab({
  repoPath,
  onDirtyChange,
}: {
  repoPath: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const onError = useGitErrorHandler();
  const qc = useQueryClient();

  const [scope, setScope] = useState<ConfigScope>("local");
  const [dirty, setDirty] = useState(false);
  const [pendingScope, setPendingScope] = useState<ConfigScope | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const fileQuery = useQuery({
    queryKey: ["configFile", repoPath, scope],
    queryFn: () => workspace.readConfigFile(scope),
  });

  const entriesQuery = useQuery({
    queryKey: ["configEntries", repoPath],
    queryFn: () => workspace.configEntries(),
  });

  const saveMutation = useMutation({
    mutationFn: (content: string) => workspace.writeConfigFile(scope, content),
    onSuccess: () => {
      setSaveError(null);
      setSaveSuccess(tr("gitSettingsTab.saved2"));
      invalidateRepoQueries(qc, repoPath);
      void fileQuery.refetch();
      void entriesQuery.refetch();
    },
    onError: (e) => {
      setSaveSuccess(null);
      setSaveError(e instanceof Error ? e.message : String(e));
      onError(e);
    },
  });

  useEffect(() => {
    if (!saveSuccess) return;
    const timer = window.setTimeout(() => setSaveSuccess(null), 5000);
    return () => window.clearTimeout(timer);
  }, [saveSuccess]);

  const handleDirtyChange = (d: boolean) => {
    setDirty(d);
    onDirtyChange(d);
  };

  const requestScopeChange = (next: ConfigScope) => {
    if (next === scope) return;
    if (dirty) {
      setPendingScope(next);
      return;
    }
    switchScope(next);
  };

  const switchScope = (next: ConfigScope) => {
    setScope(next);
    setDirty(false);
    onDirtyChange(false);
    setSaveError(null);
    setSaveSuccess(null);
    setPendingScope(null);
  };

  // local は常に書き込める前提（未取得中は false 扱いにしない）、global/system は
  // 未取得中は保守的に読み取り専用扱いにしておく（⚙ 設定モーダルの詳細セクションと同じ方針）。
  const defaultWritable = scope === "local";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <EffectiveConfigTable
        entries={entriesQuery.data ?? []}
        loading={entriesQuery.isLoading}
        error={
          entriesQuery.isError
            ? entriesQuery.error instanceof Error
              ? entriesQuery.error.message
              : String(entriesQuery.error)
            : null
        }
      />

      <div className="flex shrink-0 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold">{tr("repoEditModal.editConfig")}</h4>
          <div className="join">
            {CONFIG_SCOPES.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`join-item btn btn-xs ${scope === s.id ? "btn-primary" : "btn-outline"}`}
                onClick={() => requestScopeChange(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <p className="text-xs opacity-60">
          {CONFIG_SCOPE_HELP[scope]} {tr("repoEditModal.savingAlsoUpdatesTheEffectiveValues")}
        </p>
      </div>

      <RawFileEditorCard
        key={scope}
        virtualPath="gitconfig"
        content={fileQuery.data?.content ?? ""}
        loading={fileQuery.isLoading}
        loadError={
          fileQuery.isError
            ? fileQuery.error instanceof Error
              ? fileQuery.error.message
              : String(fileQuery.error)
            : null
        }
        readOnly={!(fileQuery.data?.writable ?? defaultWritable)}
        readOnlyReason={tr("gitSettingsTab.readOnlyNoPermission")}
        pathLabel={fileQuery.data?.path}
        saving={saveMutation.isPending}
        saveError={saveError}
        saveSuccess={saveSuccess}
        onSave={(value) => saveMutation.mutate(value)}
        onDirtyChange={handleDirtyChange}
        editorHeightClassName="h-[280px]"
      />

      {pendingScope && (
        <ConfirmDialog
          title={tr("gitSettingsTab.discardUnsavedChanges")}
          message={tr("gitSettingsTab.unsavedChangesInDiscardThemAnd", scope, pendingScope)}
          confirmLabel={tr("gitSettingsTab.discardAndSwitch")}
          danger
          onConfirm={() => switchScope(pendingScope)}
          onCancel={() => setPendingScope(null)}
        />
      )}
    </div>
  );
}

const SCOPE_BADGE: Record<ConfigScope, string> = {
  // 有効 scope を色分け: local=緑（このリポジトリ由来で意図どおり）、global=青、
  // system=橙（システム由来が勝っている＝意図と違うことに気づきやすいよう警告色）。
  local: "badge-success",
  global: "badge-info",
  system: "badge-warning",
};

/** 有効値テーブル: key | 有効(値+scope) | system | global | local。検索でキー絞り込み。 */
function EffectiveConfigTable({
  entries,
  loading,
  error,
}: {
  entries: ConfigEntry[];
  loading: boolean;
  error: string | null;
}) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.key.toLowerCase().includes(q) ||
        e.effectiveValue.toLowerCase().includes(q),
    );
  }, [entries, query]);

  return (
    <div className="flex min-h-0 shrink-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{tr("repoEditModal.effectiveValues")}</h4>
        <input
          type="text"
          className="input input-xs input-bordered w-56"
          placeholder={tr("repoEditModal.filterByKeyOrValue")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <p className="text-xs opacity-60">
        {tr("repoEditModal.whenTheSameKeyExistsIn")} <b>local &gt; global &gt; system</b> {tr("repoEditModal.inPriorityOrderTheBadgeColor")}
        <span className="text-success">local</span> /
        <span className="text-info"> global</span> /
        <span className="text-warning"> system</span>{tr("repoEditModal.label")}
      </p>

      <div className="max-h-64 overflow-auto rounded-md border border-base-300">
        {loading ? (
          <div className="flex items-center gap-2 p-3 text-xs opacity-60">
            <span className="loading loading-spinner loading-xs" />
            {tr("rawFileEditorCard.loading")}
          </div>
        ) : error ? (
          <div className="p-3 text-xs text-error">{error}</div>
        ) : filtered.length === 0 ? (
          <div className="p-3 text-xs opacity-60">
            {entries.length === 0 ? tr("repoEditModal.thereAreNoSettings") : tr("repoEditModal.noMatchingKeys")}
          </div>
        ) : (
          <table className="table table-xs table-pin-rows">
            <thead>
              <tr>
                <th>key</th>
                <th>{tr("repoEditModal.enabled")}</th>
                <th>system</th>
                <th>global</th>
                <th>local</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((e) => (
                <tr key={e.key}>
                  <td className="font-mono">{e.key}</td>
                  <td>
                    <div className="flex items-center gap-1.5">
                      <span className={`badge badge-xs ${SCOPE_BADGE[e.effectiveScope]}`}>
                        {e.effectiveScope}
                      </span>
                      <span className="max-w-56 truncate font-mono" title={e.effectiveValue}>
                        {e.effectiveValue}
                      </span>
                    </div>
                  </td>
                  <ScopeCell value={e.system} winning={e.effectiveScope === "system"} />
                  <ScopeCell value={e.global} winning={e.effectiveScope === "global"} />
                  <ScopeCell value={e.local} winning={e.effectiveScope === "local"} />
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** scope 別セル。勝っている scope は太字で強調。未設定は淡いダッシュ。 */
function ScopeCell({ value, winning }: { value?: string; winning: boolean }) {
  if (value === undefined) {
    return <td className="opacity-30">—</td>;
  }
  return (
    <td className={`font-mono ${winning ? "font-bold" : "opacity-70"}`}>
      <span className="block max-w-40 truncate" title={value}>
        {value === "" ? tr("repoEditModal.empty") : value}
      </span>
    </td>
  );
}

/** ignore / attribute サブタブ: リポジトリ直下の通常ファイルの生テキスト編集。 */
function RepoRawFileEditor({
  repoPath,
  fileName,
  helper,
  onDirtyChange,
}: {
  repoPath: string;
  fileName: string;
  helper: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const onError = useGitErrorHandler();
  const qc = useQueryClient();

  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["repoRawFile", repoPath, fileName],
    // ファイルが無いのはエラーではなく「まだ何もない」状態。fileContent が失敗したら
    // 空の編集可能コンテンツにフォールバックする（EditFileModal の emptyFileContent と同じ考え方）。
    queryFn: async (): Promise<FileContent> => {
      try {
        return await workspace.fileContent(fileName, { kind: "workdir" });
      } catch {
        return { path: fileName, text: "", encoding: "utf-8", isBinary: false, omitted: false };
      }
    },
  });

  const saveMutation = useMutation({
    mutationFn: (content: string) => workspace.writeFile(fileName, content),
    onSuccess: () => {
      setSaveError(null);
      setSaveSuccess(tr("gitSettingsTab.saved2"));
      invalidateRepoQueries(qc, repoPath);
      void query.refetch();
    },
    onError: (e) => {
      setSaveSuccess(null);
      setSaveError(e instanceof Error ? e.message : String(e));
      onError(e);
    },
  });

  useEffect(() => {
    if (!saveSuccess) return;
    const timer = window.setTimeout(() => setSaveSuccess(null), 5000);
    return () => window.clearTimeout(timer);
  }, [saveSuccess]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="shrink-0 text-xs opacity-60">{helper}</p>
      <RawFileEditorCard
        virtualPath={fileName}
        content={query.data?.text ?? ""}
        loading={query.isLoading}
        loadError={
          query.isError ? (query.error instanceof Error ? query.error.message : String(query.error)) : null
        }
        readOnly={false}
        saving={saveMutation.isPending}
        saveError={saveError}
        saveSuccess={saveSuccess}
        onSave={(value) => saveMutation.mutate(value)}
        onDirtyChange={onDirtyChange}
        editorHeightClassName="h-[420px]"
      />
    </div>
  );
}

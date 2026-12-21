import { tr } from "../../lib/i18n";
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { ConfigScope } from "../../domain/types";
import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries } from "../hooks/queries";
import { useConfigField } from "./useConfigField";
import { RawFileEditorCard } from "./RawFileEditorCard";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * ⚙ 設定モーダルの Git タブ（グローバル `git config --global` 設定）。
 *
 * RepoSettingsModal（リポジトリ個別設定）と同じ load-on-open / dirty-track / 明示保存の
 * UX を共有する。バックエンドの getConfig/setConfig はアクティブなリポジトリの GitCli 経由の
 * ため、`git config --global` 相当の操作でもリポジトリを開いていないと呼べない。未オープン時は
 * フィールドを出さず案内だけ表示する。
 *
 * 末尾の「詳細（生 config を編集）」は旧・⚙ 設定モーダル「編集」タブ（EditSettingsTab）の
 * 中身をここへ統合したもの。global/system の git config は read_config_file/
 * write_config_file 的にリポジトリ非依存（local だけ要リポジトリ）なので、リポジトリが
 * 未オープンでも編集できる。
 */

function SaveFeedback({ saving, savedFlash }: { saving: boolean; savedFlash: boolean }) {
  if (saving) return <span className="loading loading-spinner loading-xs" />;
  if (savedFlash) return <span className="text-success text-xs">{tr("gitSettingsTab.saved")}</span>;
  return null;
}

function Section({ title, helper, children }: { title: string; helper?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-base-300 pb-4">
      <h4 className="text-sm font-semibold">{title}</h4>
      {helper && <p className="text-xs opacity-60">{helper}</p>}
      {children}
    </section>
  );
}

/** テキスト系フィールド 1 行: label + input + 保存ボタン + 保存フィードバック。 */
function TextField({
  label,
  field,
  placeholder,
  type = "text",
}: {
  label: string;
  field: ReturnType<typeof useConfigField>;
  placeholder?: string;
  type?: "text" | "number";
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-40 shrink-0 text-sm opacity-80">{label}</span>
      <input
        type={type}
        className="input input-sm input-bordered min-w-0 flex-1"
        placeholder={placeholder}
        value={field.value}
        disabled={field.loading}
        onChange={(e) => field.setValue(e.target.value)}
      />
      <button
        type="button"
        className="btn btn-sm btn-outline shrink-0"
        disabled={field.loading || field.saving || !field.dirty}
        onClick={() => void field.save()}
      >
        {tr("gitSettingsTab.save")}
      </button>
      <div className="w-24 shrink-0 text-right">
        <SaveFeedback saving={field.saving} savedFlash={field.savedFlash} />
      </div>
    </div>
  );
}

/** checkbox 系フィールド 1 行: トグルした瞬間に即保存する。 */
function CheckboxField({
  label,
  helper,
  field,
}: {
  label: string;
  helper?: string;
  field: ReturnType<typeof useConfigField>;
}) {
  const checked = field.value === "true";
  return (
    <div className="flex items-center gap-2">
      <input
        type="checkbox"
        className="toggle toggle-sm"
        checked={checked}
        disabled={field.loading || field.saving}
        onChange={(e) => void field.save(e.target.checked ? "true" : "false")}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm">{label}</span>
        {helper && <span className="text-xs opacity-60">{helper}</span>}
      </div>
      <SaveFeedback saving={field.saving} savedFlash={field.savedFlash} />
    </div>
  );
}

const AUTOCRLF_OPTIONS: { value: string; label: string }[] = [
  { value: "true", label: "true" },
  { value: "input", label: "input" },
  { value: "false", label: "false" },
];

function AutocrlfField({ field }: { field: ReturnType<typeof useConfigField> }) {
  // バックエンドに unset の手段が無いため、未設定を選び直すことはできない
  // （現在値が未設定のときだけ「(未設定)」を選択肢として表示し、それ以外を選べば保存できる）。
  const isUnset = field.original === null && field.value === "";
  return (
    <div className="flex items-center gap-2">
      <span className="w-40 shrink-0 text-sm opacity-80">core.autocrlf</span>
      <select
        className="select select-sm select-bordered min-w-0 flex-1"
        value={field.value}
        disabled={field.loading}
        onChange={(e) => field.setValue(e.target.value)}
      >
        {isUnset && <option value="">{tr("gitSettingsTab.notSet")}</option>}
        {AUTOCRLF_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn btn-sm btn-outline shrink-0"
        disabled={field.loading || field.saving || !field.dirty || field.value === ""}
        onClick={() => void field.save()}
      >
        {tr("gitSettingsTab.save")}
      </button>
      <div className="w-24 shrink-0 text-right">
        <SaveFeedback saving={field.saving} savedFlash={field.savedFlash} />
      </div>
    </div>
  );
}

// アプリ全体設定として妥当な scope のみ（local はリポジトリ個別設定
// = RepoEditModal 側で扱う）。
const APP_SCOPES: { id: ConfigScope; label: string }[] = [
  { id: "global", label: "global" },
  { id: "system", label: "system" },
];

/**
 * 「詳細（生 config を編集）」サブセクション。旧 EditSettingsTab の中身をここへ移設。
 * global/system の git config を Monaco の生テキストで直接編集する（RawFileEditorCard を
 * RepoEditModal と共有）。既定は折りたたみ（構造化フィールドの下に隠しておく上級者向け機能）。
 */
function RawConfigSection() {
  const onError = useGitErrorHandler();
  const qc = useQueryClient();
  const repoPath = useAppStore((s) => s.repoPath);

  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<ConfigScope>("global");
  const [dirty, setDirty] = useState(false);
  const [pendingScope, setPendingScope] = useState<ConfigScope | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["configFile", repoPath, scope],
    queryFn: () => workspace.readConfigFile(scope),
    enabled: open,
  });

  const saveMutation = useMutation({
    mutationFn: (content: string) => workspace.writeConfigFile(scope, content),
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
    setSaveError(null);
    setSaveSuccess(null);
    setPendingScope(null);
  };

  return (
    <section className="flex flex-col gap-2 pt-1">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 text-sm font-semibold"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span>{tr("gitSettingsTab.advancedEditRawConfig")}</span>
        <span className="flex items-center gap-1 text-xs font-normal opacity-60">
          {open ? tr("browseSpreadsheetView.close") : tr("gitSettingsTab.open")}
          <span aria-hidden="true">{open ? "▲" : "▼"}</span>
        </span>
      </button>

      {open && (
        <div className="flex h-[26rem] min-h-0 flex-col gap-2">
          <p className="shrink-0 text-xs opacity-60">
            {tr("gitSettingsTab.editGlobalOrSystemGitSettings")}
          </p>

          <div className="join shrink-0">
            {APP_SCOPES.map((s) => (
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

          <RawFileEditorCard
            key={scope}
            virtualPath="gitconfig"
            content={query.data?.content ?? ""}
            loading={query.isLoading}
            loadError={
              query.isError
                ? query.error instanceof Error
                  ? query.error.message
                  : String(query.error)
                : null
            }
            readOnly={!(query.data?.writable ?? false)}
            readOnlyReason={tr("gitSettingsTab.readOnlyNoPermission")}
            pathLabel={query.data?.path}
            saving={saveMutation.isPending}
            saveError={saveError}
            saveSuccess={saveSuccess}
            onSave={(value) => saveMutation.mutate(value)}
            onDirtyChange={setDirty}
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
      )}
    </section>
  );
}

export function GitSettingsTab() {
  const repoPath = useAppStore((s) => s.repoPath);
  const onError = useGitErrorHandler();
  const hasRepo = repoPath !== null;
  // getConfig/setConfig はアクティブリポジトリの GitCli 経由で呼ぶため、リポジトリ未オープン時は
  // `open: false` にしてフックの読み込みを止めておく（無駄なエラー通知を防ぐ）。
  const open = hasRepo;

  const userName = useConfigField("user.name", { global: true, repoPath, open, onError });
  const userEmail = useConfigField("user.email", { global: true, repoPath, open, onError });
  const autocrlf = useConfigField("core.autocrlf", { global: true, repoPath, open, onError });
  const defaultBranch = useConfigField("init.defaultBranch", { global: true, repoPath, open, onError });
  const postBuffer = useConfigField("http.postBuffer", { global: true, repoPath, open, onError });
  const longpaths = useConfigField("core.longpaths", { global: true, repoPath, open, onError });
  const credentialHelper = useConfigField("credential.helper", { global: true, repoPath, open, onError });

  return (
    <div className="flex flex-col gap-4">
      {!hasRepo ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm opacity-70">{tr("gitSettingsTab.openARepositoryToEditStructured")}</p>
          <p className="text-xs opacity-50">
            {tr("gitSettingsTab.changesHereAffect")} <code className="rounded bg-base-200 px-1">git config --global</code> {tr("gitSettingsTab.equivalentToSharedAcrossAllRepositories")}
          </p>
        </div>
      ) : (
        <>
          <Section
            title={tr("gitSettingsTab.committerInformation")}
            helper={tr("gitSettingsTab.defaultCommitIdentityForAllRepositories")}
          >
            <TextField label="user.name" field={userName} placeholder={tr("gitSettingsTab.exampleTaroYamada")} />
            <TextField label="user.email" field={userEmail} placeholder={tr("gitSettingsTab.eGTaroExampleCom")} />
          </Section>

          <Section title={tr("gitSettingsTab.lineEndings")}>
            <AutocrlfField field={autocrlf} />
          </Section>

          <Section title={tr("gitSettingsTab.newRepositoryDefaults")}>
            <TextField label="init.defaultBranch" field={defaultBranch} placeholder={tr("gitSettingsTab.eGMain")} />
            <p className="-mt-1 text-xs opacity-60">{tr("gitSettingsTab.defaultBranchNameForNewRepositories")}</p>
          </Section>

          <Section title={tr("gitSettingsTab.commonTroublesomeSettings")}>
            <TextField label="http.postBuffer" field={postBuffer} type="number" placeholder={tr("gitSettingsTab.eG524288000")} />
            <p className="-mt-1 text-xs opacity-60">{tr("gitSettingsTab.increaseIfHttpCloneOrPush")}</p>
            <CheckboxField
              label="core.longpaths"
              helper={tr("gitSettingsTab.disableWindows260CharacterPathLimit")}
              field={longpaths}
            />
          </Section>
          <Section title={tr("gitSettingsTab.httpAuthentication")}>
            <TextField label="credential.helper" field={credentialHelper} placeholder="manager" />
            <p className="-mt-1 text-xs opacity-60">
              {tr("gitSettingsTab.forGitCredentialManagerUse")} <code className="rounded bg-base-200 px-1">manager</code> {tr("gitSettingsTab.set")}
            </p>
          </Section>
        </>
      )}

      <RawConfigSection />
    </div>
  );
}

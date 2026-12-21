import { tr } from "../../lib/i18n";
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { Remote } from "../../domain/types";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries } from "../hooks/queries";
import { useConfigField } from "./useConfigField";
import { RepoEditModal, type RepoEditTab } from "./RepoEditModal";

/**
 * リポジトリ設定モーダル（グラフ header の ⚙ から開く）。
 *
 * 方針（設計意図）: SourceTree のように `git config` を全部列挙しても誰も読まない。
 * ここでは「よく触る・ハマりがちな設定を数個だけキュレーションして出す + それ以外は
 * ターミナル/既存の ⚙ 設定モーダル(Git タブ)に逃がす」構成にする。
 * 各セクションは開くたびに getConfig/remotes で現在値を読み、保存は setConfig/remote
 * 系メソッドを直接呼ぶ（react-query 経由でキャッシュするのはリモート一覧のみ）。
 *
 * `useConfigField` は ⚙ 設定モーダルの Git タブ（グローバル設定）とも共有するため
 * ./useConfigField.ts に切り出してある。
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
      <span className="w-32 shrink-0 text-sm opacity-80">{label}</span>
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

/** checkbox 系フィールド 1 行: トグルした瞬間に即保存する（text と違い迷う余地が無いため）。 */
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
      <span className="w-32 shrink-0 text-sm opacity-80">core.autocrlf</span>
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

interface RemoteRowProps {
  remote: Remote;
  onSave: (name: string, url: string) => Promise<void>;
  onRemove: (name: string) => Promise<void>;
  busy: boolean;
}

function RemoteRow({ remote, onSave, onRemove, busy }: RemoteRowProps) {
  const [url, setUrl] = useState(remote.url);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const dirty = url !== remote.url;

  useEffect(() => {
    setUrl(remote.url);
  }, [remote.url]);

  return (
    <div className="flex items-center gap-2">
      <span className="w-20 shrink-0 truncate font-mono text-xs opacity-80" title={remote.name}>
        {remote.name}
      </span>
      <input
        type="text"
        className="input input-sm input-bordered min-w-0 flex-1 font-mono text-xs"
        value={url}
        disabled={busy}
        onChange={(e) => setUrl(e.target.value)}
      />
      <button
        type="button"
        className="btn btn-sm btn-outline shrink-0"
        disabled={busy || !dirty}
        onClick={() => void onSave(remote.name, url)}
      >
        {tr("repoSettingsModal.update")}
      </button>
      {confirmingRemove ? (
        <div className="flex shrink-0 items-center gap-1">
          <span className="text-xs opacity-70">{tr("repoSettingsModal.delete")}</span>
          <button
            type="button"
            className="btn btn-xs btn-error"
            disabled={busy}
            onClick={() => void onRemove(remote.name)}
          >
            {tr("repoSettingsModal.yes")}
          </button>
          <button type="button" className="btn btn-xs btn-ghost" onClick={() => setConfirmingRemove(false)}>
            {tr("repoSettingsModal.no")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-sm btn-ghost text-error shrink-0"
          disabled={busy}
          onClick={() => setConfirmingRemove(true)}
        >
          {tr("customThemeEditor.delete")}
        </button>
      )}
    </div>
  );
}

function AddRemoteRow({ onAdd, busy }: { onAdd: (name: string, url: string) => Promise<void>; busy: boolean }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const canAdd = name.trim() !== "" && url.trim() !== "";

  const submit = async () => {
    if (!canAdd) return;
    await onAdd(name.trim(), url.trim());
    setName("");
    setUrl("");
  };

  return (
    <div className="flex items-center gap-2">
      <input
        type="text"
        className="input input-sm input-bordered w-20 shrink-0"
        placeholder="name"
        value={name}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        type="text"
        className="input input-sm input-bordered min-w-0 flex-1 font-mono text-xs"
        placeholder={tr("repoSettingsModal.urlEGGitGithubCom")}
        value={url}
        disabled={busy}
        onChange={(e) => setUrl(e.target.value)}
      />
      <button
        type="button"
        className="btn btn-sm btn-primary shrink-0"
        disabled={busy || !canAdd}
        onClick={() => void submit()}
      >
        {tr("gitErrorBanner.add")}
      </button>
    </div>
  );
}

function RemotesSection({ repoPath, open }: { repoPath: string | null; open: boolean }) {
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const remotesQuery = useQuery({
    queryKey: ["repoSettingsRemotes", repoPath],
    queryFn: () => workspace.remotes(),
    enabled: open && repoPath !== null,
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["repoSettingsRemotes", repoPath] });
    invalidateRepoQueries(qc, repoPath);
  };

  const setUrlMutation = useMutation({
    mutationFn: ({ name, url }: { name: string; url: string }) => workspace.setRemoteUrl(name, url),
    onSuccess: invalidate,
    onError,
  });
  const removeMutation = useMutation({
    mutationFn: (name: string) => workspace.removeRemote(name),
    onSuccess: invalidate,
    onError,
  });
  const addMutation = useMutation({
    mutationFn: ({ name, url }: { name: string; url: string }) => workspace.addRemote(name, url),
    onSuccess: invalidate,
    onError,
  });

  const busy = setUrlMutation.isPending || removeMutation.isPending || addMutation.isPending;

  return (
    <Section title={tr("terms.remote")}>
      <div className="flex flex-col gap-2">
        {remotesQuery.isLoading && <p className="text-xs opacity-60">{tr("app.loading")}</p>}
        {remotesQuery.data?.map((r) => (
          <RemoteRow
            key={r.name}
            remote={r}
            busy={busy}
            onSave={(name, url) => setUrlMutation.mutateAsync({ name, url })}
            onRemove={(name) => removeMutation.mutateAsync(name)}
          />
        ))}
        {remotesQuery.isSuccess && remotesQuery.data.length === 0 && (
          <p className="text-xs opacity-60">{tr("repoSettingsModal.noRemotesYet")}</p>
        )}
        <AddRemoteRow busy={busy} onAdd={(name, url) => addMutation.mutateAsync({ name, url })} />
      </div>
    </Section>
  );
}

export function RepoSettingsModal() {
  const open = useAppStore((s) => s.repoSettingsOpen);
  const setOpen = useAppStore((s) => s.setRepoSettingsOpen);
  const repoPath = useAppStore((s) => s.repoPath);
  const onError = useGitErrorHandler();

  // このリポジトリ固有の生テキスト編集モーダル（config-local / ignore / attribute）。
  // 開いている間だけ RepoEditModal を body 直下へ portal する（この設定モーダルの
  // transform に閉じ込められないように RepoEditModal 側で createPortal している）。
  const [editTab, setEditTab] = useState<RepoEditTab | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // 子（RepoEditModal）が開いているときは、そちらが capture フェーズで Escape を
      // 消費するため、ここには来ない（SshConfigEditModal と同じ仕組み）。
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  const userName = useConfigField("user.name", { global: false, repoPath, open, onError });
  const userEmail = useConfigField("user.email", { global: false, repoPath, open, onError });
  const autocrlf = useConfigField("core.autocrlf", { global: false, repoPath, open, onError });
  const postBuffer = useConfigField("http.postBuffer", { global: false, repoPath, open, onError });
  const longpaths = useConfigField("core.longpaths", { global: false, repoPath, open, onError });
  const gpgSign = useConfigField("commit.gpgsign", { global: false, repoPath, open, onError });
  const signingKey = useConfigField("user.signingkey", { global: false, repoPath, open, onError });

  if (!open) return null;

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex h-[80vh] max-h-[80vh] w-[42rem] max-w-[92vw] flex-col overflow-hidden">
        <div className="mb-2 flex shrink-0 items-center justify-between">
          <h3 className="text-base font-semibold">{tr("repoSettingsModal.settingsForThisRepository")}</h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            onClick={() => setOpen(false)}
          >
            ✕
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <Section title={tr("repoSettingsModal.idForThisRepository")} helper={tr("repoSettingsModal.localUserNameAndUserEmail")}>
            <TextField label="user.name" field={userName} placeholder={tr("gitSettingsTab.exampleTaroYamada")} />
            <TextField label="user.email" field={userEmail} placeholder={tr("gitSettingsTab.eGTaroExampleCom")} />
          </Section>

          <RemotesSection repoPath={repoPath} open={open} />

          <Section title={tr("gitSettingsTab.lineEndings")}>
            <AutocrlfField field={autocrlf} />
          </Section>

          <Section title={tr("gitSettingsTab.commonTroublesomeSettings")}>
            <TextField
              label="http.postBuffer"
              field={postBuffer}
              type="number"
              placeholder={tr("gitSettingsTab.eG524288000")}
            />
            <p className="-mt-1 text-xs opacity-60">{tr("gitSettingsTab.increaseIfHttpCloneOrPush")}</p>
            <CheckboxField
              label="core.longpaths"
              helper={tr("gitSettingsTab.disableWindows260CharacterPathLimit")}
              field={longpaths}
            />
          </Section>

          <Section title={tr("repoSettingsModal.signing")}>
            <CheckboxField label="commit.gpgsign" field={gpgSign} />
            <TextField label="user.signingkey" field={signingKey} placeholder={tr("repoSettingsModal.keyId")} />
          </Section>

          <Section
            title={tr("repoSettingsModal.editRawText")}
            helper={tr("repoSettingsModal.editTheFileDirectlyConfigIncludes")}
          >
            <div role="tablist" className="tabs tabs-box w-fit">
              <button
                type="button"
                role="tab"
                className={`tab tab-sm ${editTab === "config" ? "tab-active" : ""}`}
                onClick={() => setEditTab("config")}
              >
                config
              </button>
              <button
                type="button"
                role="tab"
                className={`tab tab-sm ${editTab === "ignore" ? "tab-active" : ""}`}
                onClick={() => setEditTab("ignore")}
              >
                ignore
              </button>
              <button
                type="button"
                role="tab"
                className={`tab tab-sm ${editTab === "attribute" ? "tab-active" : ""}`}
                onClick={() => setEditTab("attribute")}
              >
                attribute
              </button>
            </div>
            <p className="text-xs opacity-60">
              config = <code className="rounded bg-base-200 px-1">.git/config</code> ／ ignore ={" "}
              <code className="rounded bg-base-200 px-1">.gitignore</code> ／ attribute ={" "}
              <code className="rounded bg-base-200 px-1">.gitattributes</code>
            </p>
          </Section>

          <Section title={tr("repoSettingsModal.otherSettings")}>
            <p className="text-xs opacity-70">
              {tr("repoSettingsModal.forOtherSettingsUseTheGit")}
              <code className="rounded bg-base-200 px-1">git config ...</code>
              {tr("repoSettingsModal.anAllInclusiveScreenIsIntentionally")}
            </p>
          </Section>
        </div>
      </div>
      <div className="modal-backdrop" onClick={() => setOpen(false)} />

      <RepoEditModal
        open={editTab !== null}
        initialTab={editTab ?? "config"}
        onClose={() => setEditTab(null)}
      />
    </div>
  );
}

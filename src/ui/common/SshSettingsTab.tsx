import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, type UseQueryResult } from "@tanstack/react-query";

import type { SshKey } from "../../domain/types";
import { copyText } from "../../lib/clipboard";
import {
  appendHostBlock,
  buildHostBlock,
  identityFileCandidates,
  isHostKnownHostRegistered,
  parseSshConfig,
  sshPrivateKeyPath,
  sshConfigHostCandidates,
  type SshConfigHost,
} from "../../lib/sshConfig";
import { workspace } from "../../services";
import { useGitErrorHandler } from "../hooks/useGitError";
import { ConfirmDialog } from "./ConfirmDialog";
import { SshConfigEditModal } from "./SshConfigEditModal";

export type SshSection = "keys" | "hosts";

/**
 * ⚙ 設定モーダルの SSH タブ。
 *
 * Astrolabe は独自の SSH 実装は持たず、システムの git / OpenSSH をそのまま使う方針
 * （§10）。「鍵」（一覧・生成）と「接続先」（~/.ssh/config の閲覧・追記・生編集、
 * known_hosts への事前追加）の 2 サブセクションに分かれる。以前はこのコンポーネント内に
 * 独自の左レール（鍵 / 接続先）を持っていたが、設定モーダルのメイン左メニューに SSH の
 * サブ項目としてネスト表示するようになったため、どのセクションを表示するかは `section`
 * prop でモーダル側から制御する。いずれもリポジトリを開いていなくても操作できる
 * （workspace 側の該当 API はリポジトリ非依存）。
 */
export function SshSettingsTab({ section }: { section: SshSection }) {
  return (
    <div className="flex flex-col gap-4">
      <SshIntroNote />
      {section === "keys" ? <SshKeysSection /> : <SshHostsSection />}
    </div>
  );
}

/** 冒頭の説明。常時表示だと場所を取るため既定で折りたたみ、▸ トグルで開閉する。 */
function SshIntroNote() {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md bg-base-200 text-xs">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-3 py-2 text-left font-medium opacity-80"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span aria-hidden="true" className="inline-block w-3 shrink-0 text-center">
          {open ? "▾" : "▸"}
        </span>
        {tr("sshSettingsTab.aboutAstrolabeSsh")}
      </button>
      {open && (
        <div className="px-3 pb-3 leading-relaxed opacity-80">
          {tr("sshSettingsTab.astrolabeUsesTheSystemGitAnd")}
          <code className="rounded bg-base-300 px-1">~/.ssh/config</code> {tr("sshSettingsTab.andExistingKeysWhenConnectingTo")}
        </div>
      )}
    </div>
  );
}

/** 成功メッセージを保持しつつ、数秒後に自動で消すだけの小さなヘルパ。 */
function useAutoClearNote(delayMs = 5000): [string | null, (v: string | null) => void] {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), delayMs);
    return () => window.clearTimeout(timer);
  }, [note, delayMs]);
  return [note, setNote];
}

/**
 * 候補付きテキスト入力（自前ドロップダウン）。
 *
 * 以前はネイティブ `<datalist>` を使っていたが、datalist の候補ポップアップは
 * ブラウザ/OS 描画で CSS が効かず、モーダル背景とほぼ同色・極細ボーダーで埋もれて
 * 見えづらい（特に入力欄が下部にあって上向きに開くとき）。そこで CommitSearchModal と
 * 同じ「relative ラッパー + 絶対配置 <ul>」方式の自前ドロップダウンにし、
 * ハッキリ区別できる面（コントラストのある背景 + 太めのボーダー + 影 + 高い z-index）を
 * 与える。上下どちらに開いても読めるよう、余白に応じて開く向きを反転する。
 */
function CandidateCombobox({
  value,
  onChange,
  candidates,
  placeholder,
  disabled,
  inputClassName,
  wrapperClassName = "relative w-full",
  onEnter,
}: {
  value: string;
  onChange: (value: string) => void;
  candidates: string[];
  placeholder?: string;
  disabled?: boolean;
  inputClassName: string;
  wrapperClassName?: string;
  onEnter?: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const blurTimer = useRef<number | undefined>(undefined);

  // 入力に対する候補の絞り込み（部分一致・大文字小文字無視）。空入力なら全件。
  const matches = useMemo(() => {
    const q = value.trim().toLowerCase();
    const list = q ? candidates.filter((c) => c.toLowerCase().includes(q)) : candidates;
    return list.slice(0, 50);
  }, [value, candidates]);

  // 入力欄の下に十分な余白が無く、上のほうが広ければ上向きに開く。
  const updateDirection = () => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setOpenUp(spaceBelow < 240 && spaceAbove > spaceBelow);
  };

  useEffect(() => () => window.clearTimeout(blurTimer.current), []);

  const show = focused && !disabled && matches.length > 0;

  return (
    <div ref={wrapRef} className={wrapperClassName}>
      <input
        type="text"
        className={inputClassName}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => {
          updateDirection();
          setFocused(true);
        }}
        onBlur={() => {
          // 候補クリック（onMouseDown）を先に確定させるため blur は少し遅延させる。
          blurTimer.current = window.setTimeout(() => setFocused(false), 120);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") onEnter?.();
        }}
      />
      {show && (
        <ul
          className={`menu menu-sm absolute left-0 right-0 z-50 max-h-56 flex-nowrap overflow-y-auto rounded-md border-2 border-base-content/20 bg-base-300 shadow-lg ${
            openUp ? "bottom-full mb-1" : "top-full mt-1"
          }`}
        >
          {matches.map((c) => (
            <li key={c}>
              <button
                type="button"
                className="block w-full truncate text-left font-mono text-xs"
                title={c}
                // onMouseDown（onClick より前・blur より前）で確定する。
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(c);
                  setFocused(false);
                }}
              >
                {c}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 鍵の一覧 + 生成フォーム。 */
function SshKeysSection() {
  const onError = useGitErrorHandler();
  const [successNote, setSuccessNote] = useAutoClearNote();
  const [localError, setLocalError] = useState<string | null>(null);

  const [name, setName] = useState("id_ed25519");
  const [type, setType] = useState<"ed25519" | "rsa">("ed25519");
  const [comment, setComment] = useState("");
  const [passphrase, setPassphrase] = useState("");
  // 鍵長は rsa のみ有効。近年 4096 以上を要求するサーバもあるため既定を 4096 とする。
  // ed25519 は固定長なので bits は送らない（undefined）。
  const [bits, setBits] = useState(4096);

  const keysQuery = useQuery({
    queryKey: ["sshKeys"],
    queryFn: () => workspace.sshKeys(),
  });

  const keygenMutation = useMutation({
    mutationFn: () =>
      workspace.sshKeygen({
        name: name.trim(),
        type,
        comment: comment.trim() || undefined,
        passphrase: passphrase || undefined,
        bits: type === "rsa" ? bits : undefined,
      }),
    onSuccess: () => {
      setLocalError(null);
      setSuccessNote(tr("sshSettingsTab.createdKey", name.trim()));
      setComment("");
      setPassphrase("");
      void keysQuery.refetch();
    },
    onError: (e) => {
      setSuccessNote(null);
      setLocalError(e instanceof Error ? e.message : String(e));
      onError(e);
    },
  });

  const submitKeygen = () => {
    if (!name.trim() || keygenMutation.isPending) return;
    keygenMutation.mutate();
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2 border-b border-base-300 pb-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold">{tr("sshSettingsTab.keyList")}</h4>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            disabled={keysQuery.isFetching}
            onClick={() => void keysQuery.refetch()}
          >
            {keysQuery.isFetching && <span className="loading loading-spinner loading-xs" />}
            {tr("commandLogModal.reload")}
          </button>
        </div>
        <p className="text-xs opacity-60">
          <code className="rounded bg-base-300 px-1">~/.ssh</code> {tr("sshSettingsTab.publicKeys")}
        </p>

        {keysQuery.isLoading && (
          <div className="flex items-center gap-2 text-xs opacity-60">
            <span className="loading loading-spinner loading-xs" />
            {tr("app.loading")}
          </div>
        )}

        {keysQuery.isError && (
          <p className="text-xs text-error">
            {keysQuery.error instanceof Error ? keysQuery.error.message : String(keysQuery.error)}
          </p>
        )}

        {keysQuery.isSuccess && keysQuery.data.length === 0 && (
          <p className="text-xs opacity-60">{tr("sshSettingsTab.noPublicKeyFoundInSsh")}</p>
        )}

        {keysQuery.isSuccess && keysQuery.data.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {keysQuery.data.map((key) => (
              <SshKeyRow key={key.path} sshKey={key} />
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h4 className="text-sm font-semibold">{tr("sshSettingsTab.createKey")}</h4>
        <p className="text-xs opacity-60">
          {tr("sshSettingsTab.aPassphraseIsRecommendedLeavingIt")}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs">
            {tr("sshSettingsTab.name")}
            <input
              type="text"
              className="input input-sm input-bordered"
              placeholder="id_ed25519"
              value={name}
              disabled={keygenMutation.isPending}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            {tr("sshSettingsTab.type")}
            <select
              className="select select-sm select-bordered"
              value={type}
              disabled={keygenMutation.isPending}
              onChange={(e) => setType(e.target.value as "ed25519" | "rsa")}
            >
              <option value="ed25519">ed25519</option>
              <option value="rsa">rsa</option>
            </select>
          </label>
          {type === "rsa" && (
            <label className="flex flex-col gap-1 text-xs">
              {tr("sshSettingsTab.keySizeBitsRsaOnly")}
              <select
                className="select select-sm select-bordered"
                value={bits}
                disabled={keygenMutation.isPending}
                onChange={(e) => setBits(Number.parseInt(e.target.value, 10))}
              >
                <option value={2048}>2048</option>
                <option value={3072}>3072</option>
                <option value={4096}>4096</option>
                <option value={8192}>8192</option>
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1 text-xs">
            {tr("sshSettingsTab.commentOptional")}
            <input
              type="text"
              className="input input-sm input-bordered"
              placeholder="you@example.com"
              value={comment}
              disabled={keygenMutation.isPending}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            {tr("sshSettingsTab.passphraseOptionalRecommended")}
            <input
              type="password"
              className="input input-sm input-bordered"
              value={passphrase}
              disabled={keygenMutation.isPending}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          </label>
        </div>
        <div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={keygenMutation.isPending || !name.trim()}
            onClick={submitKeygen}
          >
            {keygenMutation.isPending && <span className="loading loading-spinner loading-xs" />}
            {tr("gitOpsToolbar.create")}
          </button>
        </div>
        {successNote && <p className="text-xs text-success">✓ {successNote}</p>}
        {localError && <p className="text-xs text-error">{localError}</p>}
      </section>
    </div>
  );
}

/** 鍵一覧の1行。公開鍵本文と、登録・IdentityFile に使うフルパスをコピーできる。 */
function SshKeyRow({ sshKey }: { sshKey: SshKey }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState<"publicKey" | "path" | null>(null);
  const privatePath = sshPrivateKeyPath(sshKey);
  const copyPath = privatePath ?? sshKey.path;
  const pathLabel = privatePath ? tr("sshSettingsTab.privateKeyPath") : tr("sshSettingsTab.publicKeyPath");

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copyPublicKey = () => {
    void copyText(sshKey.publicKey).then(() => setCopied("publicKey"));
  };

  const copyFullPath = () => {
    void copyText(copyPath).then(() => setCopied("path"));
  };

  return (
    <li className="rounded-md bg-base-200 p-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-semibold">{sshKey.name}</span>
        {sshKey.type && <span className="badge badge-sm badge-neutral">{sshKey.type}</span>}
        <span
          className={`badge badge-sm ${sshKey.hasPrivate ? "badge-success" : "badge-ghost"}`}
        >
          {sshKey.hasPrivate ? tr("sshSettingsTab.privateKeyAvailable") : tr("sshSettingsTab.publicKeyOnly")}
        </span>
        {sshKey.fingerprint && (
          <span className="truncate font-mono text-[0.7rem] opacity-60">
            {sshKey.fingerprint}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? tr("browseSpreadsheetView.close") : tr("sshSettingsTab.showPublicKey")}
          </button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={copyPublicKey}>
            {copied === "publicKey" ? tr("sshSettingsTab.copied") : tr("sshSettingsTab.copyPublicKey")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            title={copyPath}
            onClick={copyFullPath}
          >
            {copied === "path" ? tr("sshSettingsTab.copied") : tr("sshSettingsTab.copy", pathLabel)}
          </button>
        </div>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[0.7rem] opacity-70">
        <span className="shrink-0">{pathLabel}</span>
        <code className="min-w-0 select-all truncate" title={copyPath}>
          {copyPath}
        </code>
      </div>
      {expanded && (
        <div className="mt-1.5 overflow-x-auto rounded bg-base-300 p-1.5">
          <code className="whitespace-pre text-[0.7rem]">{sshKey.publicKey}</code>
        </div>
      )}
    </li>
  );
}

/** 接続先: ~/.ssh/config の構造化ビュー（折りたたみ行） + 追加フォーム + 生編集モーダル、known_hosts 追加。 */
function SshHostsSection() {
  const onError = useGitErrorHandler();

  const configQuery: UseQueryResult<string> = useQuery({
    queryKey: ["sshConfig"],
    queryFn: () => workspace.readSshConfig(),
  });

  const parsedHosts = useMemo(
    () => (configQuery.data !== undefined ? parseSshConfig(configQuery.data) : []),
    [configQuery.data],
  );

  // known_hosts への登録状況（各ホスト行の「known_hosts✓」チップ、および
  // known_hosts 追加フォームの host 入力の datalist 候補に使う）。
  const knownHostsQuery = useQuery({
    queryKey: ["knownHostsList"],
    queryFn: () => workspace.knownHostsList(),
  });
  const knownHosts = knownHostsQuery.data ?? [];

  // ホストを追加フォームの IdentityFile 用 datalist 候補（秘密鍵を持つ鍵のパス）。
  const sshKeysForIdentityFile = useQuery({
    queryKey: ["sshKeys"],
    queryFn: () => workspace.sshKeys(),
  });
  const identityFileOptions = useMemo(
    () => identityFileCandidates(sshKeysForIdentityFile.data ?? []),
    [sshKeysForIdentityFile.data],
  );

  // known_hosts 追加フォームの host 入力用 datalist 候補（ssh config の Host/HostName）。
  const knownHostCandidates = useMemo(
    () => sshConfigHostCandidates(parsedHosts),
    [parsedHosts],
  );

  // ── 生テキスト編集（Monaco モーダル） ──
  const [rawEditOpen, setRawEditOpen] = useState(false);
  const [rawSuccess, setRawSuccess] = useAutoClearNote();
  const [rawError, setRawError] = useState<string | null>(null);

  const saveRawMutation = useMutation({
    mutationFn: (content: string) => workspace.writeSshConfig(content),
    onSuccess: () => {
      setRawError(null);
      setRawSuccess(tr("gitSettingsTab.saved2"));
      setRawEditOpen(false);
      void configQuery.refetch();
    },
    onError: (e) => {
      setRawSuccess(null);
      setRawError(e instanceof Error ? e.message : String(e));
      onError(e);
    },
  });

  // ── ホストを追加（構造化フォーム。末尾に Host ブロックを追記して保存） ──
  const [hostAlias, setHostAlias] = useState("");
  const [hostName, setHostName] = useState("");
  const [hostUser, setHostUser] = useState("");
  const [hostPort, setHostPort] = useState("");
  const [hostIdentityFile, setHostIdentityFile] = useState("");
  const [hostAllowLegacyRsa, setHostAllowLegacyRsa] = useState(false);
  const [addSuccess, setAddSuccess] = useAutoClearNote();
  const [addError, setAddError] = useState<string | null>(null);
  const [confirmAddOpen, setConfirmAddOpen] = useState(false);

  const addHostMutation = useMutation({
    mutationFn: (nextContent: string) => workspace.writeSshConfig(nextContent),
    onSuccess: () => {
      setAddError(null);
      setAddSuccess(tr("sshSettingsTab.addedHost", hostAlias.trim()));
      setConfirmAddOpen(false);
      setHostAlias("");
      setHostName("");
      setHostUser("");
      setHostPort("");
      setHostIdentityFile("");
      setHostAllowLegacyRsa(false);
      void configQuery.refetch();
    },
    onError: (e) => {
      setAddSuccess(null);
      setConfirmAddOpen(false);
      setAddError(e instanceof Error ? e.message : String(e));
      onError(e);
    },
  });

  const submitAddHost = () => {
    const alias = hostAlias.trim();
    const hn = hostName.trim();
    if (!alias || !hn || addHostMutation.isPending) return;
    const block = buildHostBlock({
      host: alias,
      hostName: hn,
      user: hostUser.trim() || undefined,
      port: hostPort.trim() || undefined,
      identityFile: hostIdentityFile.trim() || undefined,
      allowLegacyRsa: hostAllowLegacyRsa,
    });
    const next = appendHostBlock(configQuery.data ?? "", block);
    addHostMutation.mutate(next);
  };

  // ── known_hosts への事前追加 ──
  const [host, setHost] = useState("");
  const [knownHostSuccess, setKnownHostSuccess] = useAutoClearNote();
  const [knownHostError, setKnownHostError] = useState<string | null>(null);

  const addKnownHostMutation = useMutation({
    mutationFn: (h: string) => workspace.addKnownHost(h),
    onSuccess: (_data, h) => {
      setKnownHostError(null);
      setKnownHostSuccess(tr("sshSettingsTab.addedToKnownHosts", h));
      setHost("");
      void knownHostsQuery.refetch();
    },
    onError: (e) => {
      setKnownHostSuccess(null);
      setKnownHostError(e instanceof Error ? e.message : String(e));
      onError(e);
    },
  });

  const submitKnownHost = () => {
    const h = host.trim();
    if (!h || addKnownHostMutation.isPending) return;
    addKnownHostMutation.mutate(h);
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2 border-b border-base-300 pb-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold">{tr("sshSettingsTab.hostListSshConfig")}</h4>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            disabled={configQuery.isFetching}
            onClick={() => void configQuery.refetch()}
          >
            {configQuery.isFetching && <span className="loading loading-spinner loading-xs" />}
            {tr("commandLogModal.reload")}
          </button>
        </div>

        {configQuery.isLoading && (
          <div className="flex items-center gap-2 text-xs opacity-60">
            <span className="loading loading-spinner loading-xs" />
            {tr("app.loading")}
          </div>
        )}
        {configQuery.isError && (
          <p className="text-xs text-error">
            {configQuery.error instanceof Error
              ? configQuery.error.message
              : String(configQuery.error)}
          </p>
        )}
        {configQuery.isSuccess && parsedHosts.length === 0 && (
          <p className="text-xs opacity-60">{tr("sshSettingsTab.hostEntryNotFound")}</p>
        )}
        {configQuery.isSuccess && parsedHosts.length > 0 && (
          <ul className="flex flex-col gap-1">
            {parsedHosts.map((h, i) => (
              <SshConfigHostRow key={`${h.host}-${i}`} entry={h} knownHosts={knownHosts} />
            ))}
          </ul>
        )}

        <div className="mt-2 flex flex-col gap-2 rounded-md bg-base-200 p-2">
          <h5 className="text-xs font-semibold">{tr("sshSettingsTab.addHost")}</h5>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs">
              {tr("sshSettingsTab.hostAlias")}
              <input
                type="text"
                className="input input-xs input-bordered"
                placeholder="myserver"
                value={hostAlias}
                disabled={addHostMutation.isPending}
                onChange={(e) => setHostAlias(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              HostName
              <input
                type="text"
                className="input input-xs input-bordered"
                placeholder="example.com"
                value={hostName}
                disabled={addHostMutation.isPending}
                onChange={(e) => setHostName(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              {tr("sshSettingsTab.userOptional")}
              <input
                type="text"
                className="input input-xs input-bordered"
                value={hostUser}
                disabled={addHostMutation.isPending}
                onChange={(e) => setHostUser(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              {tr("sshSettingsTab.portOptional")}
              <input
                type="text"
                className="input input-xs input-bordered"
                value={hostPort}
                disabled={addHostMutation.isPending}
                onChange={(e) => setHostPort(e.target.value)}
              />
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs">
              {tr("sshSettingsTab.identityfileOptional")}
              <CandidateCombobox
                value={hostIdentityFile}
                onChange={setHostIdentityFile}
                candidates={identityFileOptions}
                placeholder="~/.ssh/id_ed25519"
                disabled={addHostMutation.isPending}
                inputClassName="input input-xs input-bordered w-full"
              />
            </label>
            <label className="col-span-2 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={hostAllowLegacyRsa}
                disabled={addHostMutation.isPending}
                onChange={(e) => setHostAllowLegacyRsa(e.target.checked)}
              />
              {tr("sshSettingsTab.allowSshRsaForOldServers")}
            </label>
          </div>
          <div>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={addHostMutation.isPending || !hostAlias.trim() || !hostName.trim()}
              onClick={() => setConfirmAddOpen(true)}
            >
              {addHostMutation.isPending && (
                <span className="loading loading-spinner loading-xs" />
              )}
              {tr("sshSettingsTab.addHost")}
            </button>
          </div>
          {addSuccess && <p className="text-xs text-success">✓ {addSuccess}</p>}
          {addError && <p className="text-xs text-error">{addError}</p>}
        </div>
      </section>

      <section className="flex flex-col gap-2 border-b border-base-300 pb-4">
        <h4 className="text-sm font-semibold">{tr("sshSettingsTab.rawTextEditor")}</h4>
        <p className="text-xs opacity-60">
          {tr("sshSettingsTab.editSshConfigDirectlyEditOr")}
        </p>
        {configQuery.isSuccess && (
          <p className="font-mono text-xs opacity-60">
            {(configQuery.data.match(/\n/g)?.length ?? 0) + 1} {tr("sshSettingsTab.line")}
          </p>
        )}
        <div>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            disabled={configQuery.isLoading}
            onClick={() => setRawEditOpen(true)}
          >
            {tr("sshSettingsTab.editAsRawText")}
          </button>
        </div>
        {rawSuccess && <p className="text-xs text-success">✓ {rawSuccess}</p>}
        {rawError && !rawEditOpen && <p className="text-xs text-error">{rawError}</p>}
      </section>

      <section className="flex flex-col gap-2">
        <h4 className="text-sm font-semibold">{tr("sshSettingsTab.preAddHostToKnownHosts")}</h4>
        <p className="text-xs opacity-60">
          {tr("sshSettingsTab.registerTheDestinationHostSKey")}
        </p>
        <div className="flex items-center gap-2">
          <CandidateCombobox
            value={host}
            onChange={setHost}
            candidates={knownHostCandidates}
            placeholder={tr("gitErrorBanner.hostEGGithubCom")}
            disabled={addKnownHostMutation.isPending}
            inputClassName="input input-sm input-bordered w-full"
            wrapperClassName="relative min-w-0 flex-1"
            onEnter={submitKnownHost}
          />
          <button
            type="button"
            className="btn btn-sm btn-primary shrink-0"
            disabled={addKnownHostMutation.isPending || !host.trim()}
            onClick={submitKnownHost}
          >
            {addKnownHostMutation.isPending && (
              <span className="loading loading-spinner loading-xs" />
            )}
            {tr("gitErrorBanner.add")}
          </button>
        </div>
        {knownHostSuccess && <p className="text-xs text-success">✓ {knownHostSuccess}</p>}
        {knownHostError && <p className="text-xs text-error">{knownHostError}</p>}
      </section>

      <SshConfigEditModal
        open={rawEditOpen}
        content={configQuery.data ?? ""}
        busy={saveRawMutation.isPending}
        error={rawError}
        onSave={(value) => saveRawMutation.mutate(value)}
        onClose={() => setRawEditOpen(false)}
      />

      {confirmAddOpen && (
        <ConfirmDialog
          title={tr("sshSettingsTab.addHost")}
          message={tr("sshSettingsTab.addHostToSshConfig", hostAlias.trim())}
          confirmLabel={tr("gitErrorBanner.add")}
          busy={addHostMutation.isPending}
          onConfirm={submitAddHost}
          onCancel={() => setConfirmAddOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * ~/.ssh/config の構造化ビュー1行。既定で折りたたみ（`▸ Host <alias>` のみ表示）とし、
 * クリックで展開すると HostName/User/Port/IdentityFile 等のパラメータを表示する
 * （ホストが多数登録されていても一覧がスクロールしやすいように）。
 * known_hosts に登録済みなら「known_hosts✓」チップを添える（best-effort 判定）。
 */
function SshConfigHostRow({
  entry,
  knownHosts,
}: {
  entry: SshConfigHost;
  knownHosts: string[];
}) {
  const [expanded, setExpanded] = useState(false);
  const paramEntries = Object.entries(entry.params);
  const registered = isHostKnownHostRegistered(entry, knownHosts);

  return (
    <li className="rounded-md bg-base-200">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-2 py-1.5 text-left"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span aria-hidden="true" className="inline-block w-3 shrink-0 text-center text-xs opacity-60">
          {/* アプリ全体で統一の小三角ペア ▸(畳)/▾(展開)。以前は畳を大三角 ▶ にしていたため、
              展開した瞬間に記号が小さくなって見える不具合があった。 */}
          {expanded ? "▾" : "▸"}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold">
          Host {entry.host}
        </span>
        {registered ? (
          <span className="badge badge-xs badge-success shrink-0">known_hosts✓</span>
        ) : (
          <span className="badge badge-xs badge-ghost shrink-0 opacity-50">{tr("sshSettingsTab.unregistered")}</span>
        )}
      </button>
      {expanded && (
        <div className="px-2 pb-2 pl-7">
          {paramEntries.length > 0 ? (
            <ul className="flex flex-col gap-0.5 text-[0.7rem] opacity-80">
              {paramEntries.map(([k, v]) => (
                <li key={k} className="font-mono">
                  {k} {v}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.7rem] opacity-60">{tr("sshSettingsTab.noParameters")}</p>
          )}
        </div>
      )}
    </li>
  );
}

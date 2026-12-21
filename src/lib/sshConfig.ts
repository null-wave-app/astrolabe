// ~/.ssh/config のごく軽量なパーサ / 生成ヘルパ（フレームワーク非依存）。
//
// 目的は SshSettingsTab の「構造化ビュー（閲覧 + 末尾への追記）」を支えることであり、
// コメント・空行・インデント・重複キーなどを完全に保持した往復編集は狙わない
// （それは「生テキスト編集」側の役目。SshSettingsTab.tsx 参照）。
// 追加は常に新しい `Host` ブロックを末尾に足すだけなので、既存内容を壊さない。

import type { SshKey } from "../domain/types";

export interface SshConfigHost {
  /** `Host` 行の値（複数パターン指定の場合はスペース区切りのまま保持） */
  host: string;
  /** そのブロック内の `Key Value` 行。キーは元の表記のまま（重複キーは後勝ち） */
  params: Record<string, string>;
}

/**
 * ssh_config 形式のテキストを `Host` ブロックの配列にパースする。
 * 最初の `Host` 行より前にある行（グローバルオプション等）は無視する。
 */
export function parseSshConfig(content: string): SshConfigHost[] {
  const hosts: SshConfigHost[] = [];
  let current: SshConfigHost | null = null;

  for (const rawLine of content.split(/\r\n|\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const m = line.match(/^(\S+)\s+(.+)$/);
    if (!m) continue;
    const [, key, rawValue] = m;
    const value = stripQuotes(rawValue.trim());

    if (key.toLowerCase() === "host") {
      current = { host: value, params: {} };
      hosts.push(current);
    } else if (current) {
      current.params[key] = value;
    }
  }

  return hosts;
}

function stripQuotes(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
}

export interface NewSshHostInput {
  /** `Host` エイリアス（パターン） */
  host: string;
  hostName?: string;
  user?: string;
  port?: string;
  identityFile?: string;
  /** 古いサーバー向け。ユーザーが明示した場合だけ ssh-rsa/SHA-1 を許可する。 */
  allowLegacyRsa?: boolean;
}

/** OpenSSH config は `~/.ssh/...` のように `/` を使う。
 * Windows の `~\\.ssh\\...` は tilde_expand が「\\.ssh をユーザー名」と誤解するため、
 * フォームで作る値は常に OpenSSH 形式へ正規化する。 */
export function normalizeIdentityFilePath(value: string): string {
  const path = value.trim();
  if (!path) return path;
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
    return `~/${path.slice(1).replace(/^[/\\]+/, "").replace(/\\/g, "/")}`;
  }
  return path.replace(/\\/g, "/");
}

/** 新しい `Host` ブロックのテキストを組み立てる（末尾追記用。空欄の項目は出力しない）。 */
export function buildHostBlock(input: NewSshHostInput): string {
  const lines = [`Host ${input.host}`];
  if (input.hostName) lines.push(`    HostName ${input.hostName}`);
  if (input.user) lines.push(`    User ${input.user}`);
  if (input.port) lines.push(`    Port ${input.port}`);
  if (input.identityFile) lines.push(`    IdentityFile ${normalizeIdentityFilePath(input.identityFile)}`);
  if (input.allowLegacyRsa) lines.push("    PubkeyAcceptedKeyTypes +ssh-rsa");
  return lines.join("\n");
}

/**
 * 既存の config テキストの末尾に新しい `Host` ブロックを追記する。
 * 既存内容は一切変更しない（末尾の空白を整えつつ空行区切りを1つ入れるのみ）。
 */
export function appendHostBlock(content: string, block: string): string {
  const trimmed = content.replace(/\s+$/, "");
  if (!trimmed) return `${block}\n`;
  return `${trimmed}\n\n${block}\n`;
}

/**
 * 鍵一覧が返す path から、IdentityFile に指定する秘密鍵のフルパスを得る。
 * 通常は公開鍵の `.pub` パス、公開鍵ファイルを持たない鍵は秘密鍵自身のパスが入るため、
 * 前者だけ拡張子を外す。秘密鍵が無い鍵は null。
 */
export function sshPrivateKeyPath(key: SshKey): string | null {
  if (!key.hasPrivate) return null;
  return key.path.replace(/\.pub$/i, "");
}

/**
 * IdentityFile 入力欄（datalist）の候補。秘密鍵を持つ鍵（`hasPrivate`）についてのみ、
 * その秘密鍵のパス（公開鍵パスから末尾の `.pub` を除いたもの）を提案する。
 * 順序は `keys` の並び順を保ち、重複は除去する。
 */
export function identityFileCandidates(keys: SshKey[]): string[] {
  const seen = new Set<string>();
  for (const key of keys) {
    const path = sshPrivateKeyPath(key);
    if (path) seen.add(path);
  }
  return [...seen];
}

/**
 * known_hosts 追加フォーム（datalist）の候補。ssh config に登場する `Host` エイリアス
 * （スペース区切りの複数パターンはそれぞれ分解）と `HostName` の値をまとめて重複除去する。
 * `*` / `?` を含むパターン（ワイルドカード指定）は実在のホスト名ではないため除外する。
 */
export function sshConfigHostCandidates(hosts: SshConfigHost[]): string[] {
  const seen = new Set<string>();
  const addIfConcrete = (value: string | undefined) => {
    if (value && !/[*?]/.test(value)) seen.add(value);
  };
  for (const entry of hosts) {
    for (const alias of entry.host.split(/\s+/)) addIfConcrete(alias);
    addIfConcrete(entry.params.HostName);
  }
  return [...seen];
}

/**
 * ある ssh config の Host エントリが known_hosts に登録済みか（best-effort）。
 * Host エイリアス（複数パターンの場合はどれか一つ）か HostName が
 * `knownHostsList()` の結果に含まれていれば登録済みとみなす。
 * known_hosts のハッシュ化行は列挙不可能なため、あくまで簡易判定。
 */
export function isHostKnownHostRegistered(entry: SshConfigHost, knownHosts: string[]): boolean {
  if (knownHosts.length === 0) return false;
  const known = new Set(knownHosts);
  const candidates = [...entry.host.split(/\s+/), entry.params.HostName].filter(
    (v): v is string => Boolean(v),
  );
  return candidates.some((c) => known.has(c));
}

import type { CommitId, Signature } from "../domain/types";

// CommitId まわりの純粋ヘルパの置き場。
// short hash はフル hash のプレフィックスなので long だけ保持すれば導出できる。
// ⚠️ git CLI と厳密一致の abbrev（リポジトリ内で一意な最短長）が要るときは
//    log 取得時に git 側で --abbrev-commit した値を別途持つこと（P0 では不要）。

/** 表示用の短縮 hash。長さは仮定しない（SHA-256 リポジトリは 64 文字）。 */
export const shortId = (id: CommitId, len = 7): string => id.slice(0, len);

/**
 * コミット時刻を簡潔なローカル日時表記にフォーマットする（例: "2026-07-11 14:30"）。
 *
 * Signature.timestamp は UTC epoch 秒、tzOffsetMinutes は著者環境の UTC からの
 * オフセット分。閲覧者のブラウザの TZ に依存させると同じコミットが人によって
 * 違う時刻に見えてしまうため、あえて「コミットが記録した著者側のオフセット」を
 * 加算してから UTC getter で読み出す（= 著者のローカル壁時計時刻を再現する）。
 */
export function formatCommitDateTime(sig: Pick<Signature, "timestamp" | "tzOffsetMinutes">): string {
  const localMs = (sig.timestamp + sig.tzOffsetMinutes * 60) * 1000;
  const d = new Date(localMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

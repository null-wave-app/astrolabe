// 実行ログタブ（§12 監査ログ）の表示用フォーマッタ。純粋関数のみ（テスト対象）。

/**
 * 実行時間の短縮表示。1000ms 未満は "NNNms"、以上は "N.Ns"（小数1桁）。
 * 例: formatDuration(999) === "999ms" / formatDuration(1234) === "1.2s"
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Unix epoch ミリ秒を短い時刻表記へ。既定は当日なら "HH:MM:SS"、
 * それ以外の日付は "MM/DD HH:MM:SS"。基準時刻 `now` は当日判定用（テスト注入可）。
 */
export function formatLogTime(unixMs: number, now: Date = new Date()): string {
  const d = new Date(unixMs);
  if (Number.isNaN(d.getTime())) return "-";
  const hms = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return hms;
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hms}`;
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

/**
 * エントリが「失敗」かどうか。`exitCode` が非ゼロ数値なら失敗、
 * それ以外は `success === false` を失敗とみなす（LogRow の ok 判定の裏返し）。
 * 「エラーのみ」フィルタで使用。
 */
export function isFailedEntry(entry: {
  success: boolean;
  exitCode?: number | null;
}): boolean {
  if (typeof entry.exitCode === "number") return entry.exitCode !== 0;
  return entry.success === false;
}

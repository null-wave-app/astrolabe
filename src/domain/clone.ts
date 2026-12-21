import { tr } from "../lib/i18n";
// §1 クローン進捗ストリーミングの契約。
// ⚠️ src-tauri/src/clone_progress.rs の `CloneEvent` と対応。
// `#[serde(tag = "type", rename_all = "camelCase")]` なので JS 側では
// `{ type: "progress", phase, current, total, percent, phaseIndex, phaseTotal, raw }` /
// `{ type: "log", line }` / `{ type: "done", success }` として届く。
//
// 実際の行パース（`\r`/`\n` 区切り、フェーズ名/percent/(x/y) の抽出）は Rust 側
// （`clone_progress::parse_progress_line`、cargo test でカバー）が行う。ここでは
// 既にパース済みの `CloneEvent` を UI 表示用テキストへ変換する純粋関数のみを持つ。

export interface CloneProgress {
  /** 既知フェーズ名（例 "Counting objects" / "Receiving objects" / "Resolving deltas"）。 */
  phase: string;
  current: number;
  total: number;
  /** 0-100 */
  percent: number;
  /** 1-based。1=Counting/Compressing（remote側）, 2=Receiving objects, 3=Resolving deltas/Updating files */
  phaseIndex: number;
  phaseTotal: number;
  /** パース元の生テキスト（ログ表示にそのまま使う）。 */
  raw: string;
}

export type CloneEvent =
  | ({ type: "progress" } & CloneProgress)
  | { type: "log"; line: string }
  | { type: "done"; success: boolean };

/**
 * 進捗バー上のラベルを組み立てる（純粋関数）。
 * 例: "フェーズ (2/3): Receiving objects  620/1000"
 */
export function formatCloneProgressLabel(p: CloneProgress): string {
  return tr("clone.phase", p.phaseIndex, p.phaseTotal, p.phase, p.current, p.total);
}

/**
 * ログ表示エリア向けに、イベント1件を1行のテキストへ変換する（純粋関数）。
 * - `progress`（既知フェーズとしてパース済み）… 生テキスト（`raw`）をそのまま返す。
 * - `log`（未パース行。フォールバック）… その行をそのまま返す。
 * - `done`（プロセス終了）… 終了サマリを返す。
 */
export function describeCloneEvent(event: CloneEvent): string {
  switch (event.type) {
    case "progress":
      return event.raw;
    case "log":
      return event.line;
    case "done":
      return event.success ? tr("clone.cloneComplete") : tr("clone.cloneFailed");
  }
}

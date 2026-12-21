// §12 P2a: 埋め込みコマンドログ / git 実行パネル（"terminal"）の契約。
// ⚠️ src-tauri/src/terminal.rs の `TerminalEvent` と対応。
// `#[serde(tag = "type", rename_all = "camelCase")]` なので JS 側では
// `{ type: "stdout", chunk }` / `{ type: "stderr", chunk }` / `{ type: "exit", code }` として届く。

export type TerminalEvent =
  | { type: "stdout"; chunk: string }
  | { type: "stderr"; chunk: string }
  | { type: "exit"; code: number };

export type PtyEvent =
  | { type: "output"; data: string; bytes: number }
  | { type: "exit"; code: number };

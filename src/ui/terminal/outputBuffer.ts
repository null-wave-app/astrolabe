// §12 P2a: コマンドログ出力の行モデル。
// 生ストリームをそのまま溜めると git clone/fetch の `\r` プログレスバーが
// 何百行にも化けてしまうため、ここで `\r`（行の上書き）/ `\n`（行確定）を解釈し、
// 表示用の「行」配列へ変換する。ANSI エスケープ（色・カーソル移動）も簡易正規表現で
// 除去する（フルカラー対応は将来の xterm.js 版で行う。§12）。

export type LineKind = "prompt" | "stdout" | "stderr" | "exitOk" | "exitError";

export interface OutputLine {
  text: string;
  kind: LineKind;
}

export interface TerminalOutputState {
  lines: OutputLine[];
}

/** 表示行の上限。超えたら古い行から捨てる（長時間の出力でメモリ/DOM が肥大化しないように）。 */
export const MAX_LINES = 5000;

// 簡易 ANSI エスケープ検出（CSI シーケンス: ESC [ ...つづき... 英字）。
// eslint 的には文字クラス内のエスケープ不要だが \x1b は制御文字なので明示。
const ANSI_PATTERN = /\x1b\[[0-9;]*[A-Za-z]/g;

/** ANSI エスケープシーケンスを取り除く。フル対応ではなく可読性維持のための簡易処理。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

export function createEmptyOutput(): TerminalOutputState {
  return { lines: [] };
}

function capLines(lines: OutputLine[]): OutputLine[] {
  if (lines.length <= MAX_LINES) return lines;
  return lines.slice(lines.length - MAX_LINES);
}

/**
 * stdout/stderr の生チャンクを行モデルへ取り込む。
 * - `\n` … 現在行を確定し、新しい空行を開始する。
 * - `\r` … 現在行の内容を破棄する（＝上書き。git 転送の進捗表示用）。
 * - それ以外 … 現在行に追記する。
 */
export function appendChunk(
  state: TerminalOutputState,
  kind: "stdout" | "stderr",
  rawChunk: string,
): TerminalOutputState {
  const chunk = stripAnsi(rawChunk);
  if (chunk === "") return state;

  const lines = state.lines.slice();
  if (lines.length === 0) lines.push({ text: "", kind });
  let lastIndex = lines.length - 1;
  let current: OutputLine = { ...lines[lastIndex] };

  // \r と \n をトークンとして保ったまま分割する。
  const parts = chunk.split(/(\r|\n)/);
  for (const part of parts) {
    if (part === "") continue;
    if (part === "\n") {
      lines[lastIndex] = current;
      current = { text: "", kind };
      lines.push(current);
      lastIndex++;
    } else if (part === "\r") {
      current = { text: "", kind };
    } else {
      current = { text: current.text + part, kind };
    }
  }
  lines[lastIndex] = current;

  return { lines: capLines(lines) };
}

/**
 * プロンプトのエコー（`❯ git status`）や終了コード行のような、常に単独で完結した行を追加する。
 * 直前の行が空の書きかけ行ならそこを差し替え、そうでなければ新規行として追加する。
 * 追加後は次の出力のための空行を用意しておく。
 */
export function pushLine(
  state: TerminalOutputState,
  text: string,
  kind: LineKind,
): TerminalOutputState {
  const lines = state.lines.slice();
  const last = lines[lines.length - 1];
  if (last && last.text === "") {
    lines[lines.length - 1] = { text, kind };
  } else {
    lines.push({ text, kind });
  }
  lines.push({ text: "", kind: "stdout" });
  return { lines: capLines(lines) };
}

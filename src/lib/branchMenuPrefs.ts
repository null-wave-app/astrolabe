// ブランチ右クリックメニューの「追加表示」オプション（localStorage 永続）。
// 既定はどちらも false（右クリックは単一ブランチ操作だけの軽い状態）。設定で ON にすると
// 一括系の入口（指定ブランチへマージ / 複数ブランチへマージ fan-out）を右クリックにも出す。

const KEY_MERGE_TO_ONE = "gitgui.branchMenu.showMergeToOne";
const KEY_FANOUT = "gitgui.branchMenu.showFanout";

function read(key: string): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(key) === "1";
}

function write(key: string, value: boolean): boolean {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(key, value ? "1" : "0");
    } catch {
      /* ignore（プライベートモード等で書けなくても致命的ではない） */
    }
  }
  return value;
}

export function getBranchMenuShowMergeToOne(): boolean {
  return read(KEY_MERGE_TO_ONE);
}
export function setBranchMenuShowMergeToOne(value: boolean): boolean {
  return write(KEY_MERGE_TO_ONE, value);
}
export function getBranchMenuShowFanout(): boolean {
  return read(KEY_FANOUT);
}
export function setBranchMenuShowFanout(value: boolean): boolean {
  return write(KEY_FANOUT, value);
}

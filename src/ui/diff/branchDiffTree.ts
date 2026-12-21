import type { FileDiff } from "../../domain/diff";

/**
 * ブランチ差分ビューアーの「Tree」表示用の、パス配列 → ディレクトリツリー変換ヘルパ。
 * 各ファイルパスを "/" で分割し、ディレクトリを入れ子ノード、ファイルを葉ノードにする。
 * 依存ゼロの純関数なのでユニットテストしやすい（branchDiffTree.test.ts）。
 */

export interface TreeFileNode {
  kind: "file";
  /** basename（最後の "/" 以降）。 */
  name: string;
  /** ルートからのフルパス（一覧クリック時に selectedPath へ渡す値）。 */
  path: string;
}

export interface TreeDirNode {
  kind: "dir";
  /** このディレクトリ 1 階層分の名前。 */
  name: string;
  /** ルートからのフルパス（展開状態の Set のキーに使う）。 */
  path: string;
  children: TreeNode[];
}

export type TreeNode = TreeDirNode | TreeFileNode;

/**
 * パス配列をディレクトリツリーに組み立てる。
 * ディレクトリを先・ファイルを後にし、それぞれ名前の昇順（locale 順）でソートする。
 */
export function buildPathTree(paths: readonly string[]): TreeNode[] {
  const root: TreeDirNode = { kind: "dir", name: "", path: "", children: [] };
  const dirMap = new Map<string, TreeDirNode>();
  dirMap.set("", root);

  for (const p of paths) {
    if (!p) continue;
    const parts = p.split("/");
    let parent = root;
    let parentPath = "";
    // 末尾のファイル名を除いた各階層をディレクトリとして辿る / 作る。
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i];
      const dirPath = parentPath ? `${parentPath}/${name}` : name;
      let dir = dirMap.get(dirPath);
      if (!dir) {
        dir = { kind: "dir", name, path: dirPath, children: [] };
        dirMap.set(dirPath, dir);
        parent.children.push(dir);
      }
      parent = dir;
      parentPath = dirPath;
    }
    parent.children.push({ kind: "file", name: parts[parts.length - 1], path: p });
  }

  sortNodes(root.children);
  return root.children;
}

function sortNodes(nodes: TreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const n of nodes) {
    if (n.kind === "dir") sortNodes(n.children);
  }
}

/** ツリー内の全ディレクトリのフルパスを返す（全展開ボタン用に展開 Set を作る）。 */
export function collectDirPaths(nodes: readonly TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: readonly TreeNode[]) => {
    for (const n of ns) {
      if (n.kind === "dir") {
        out.push(n.path);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return out;
}

/** FileDiff の hunk から追加行数 / 削除行数を数える（一覧の +N / -M 表示用）。 */
export function countDiffLines(file: FileDiff): { adds: number; dels: number } {
  let adds = 0;
  let dels = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") adds++;
      else if (line.kind === "del") dels++;
    }
  }
  return { adds, dels };
}

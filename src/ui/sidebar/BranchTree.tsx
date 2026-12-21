import { tr } from "../../lib/i18n";
import { useMemo, useState } from "react";

import type { Branch } from "../../domain/types";

// ── ツリー構築（"/" で階層化） ─────────────────────────────
interface Leaf {
  type: "leaf";
  name: string;
  branch: Branch;
}
interface Folder {
  type: "folder";
  name: string;
  path: string;
  children: TreeNode[];
}
type TreeNode = Folder | Leaf;

function buildTree(branches: Branch[]): TreeNode[] {
  const root: Folder = { type: "folder", name: "", path: "", children: [] };
  for (const branch of branches) {
    const parts = branch.name.split("/");
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      const fpath = parts.slice(0, i + 1).join("/");
      let next = cur.children.find(
        (n): n is Folder => n.type === "folder" && n.name === seg,
      );
      if (!next) {
        next = { type: "folder", name: seg, path: fpath, children: [] };
        cur.children.push(next);
      }
      cur = next;
    }
    cur.children.push({ type: "leaf", name: parts[parts.length - 1], branch });
  }
  sortNodes(root.children);
  return root.children;
}

function sortNodes(nodes: TreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === "folder" ? -1 : 1; // folders first
    return a.name.localeCompare(b.name);
  });
  for (const n of nodes) if (n.type === "folder") sortNodes(n.children);
}

// ── 折りたたみ状態の永続化 ─────────────────────────────────
function loadCollapsed(key: string): Set<string> {
  if (typeof localStorage === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((s) => typeof s === "string") : []);
  } catch {
    return new Set();
  }
}
function saveCollapsed(key: string, set: Set<string>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify([...set]));
  } catch {
    /* ignore */
  }
}

// ── ブランチ行（インデント対応） ────────────────────────────
const INDENT_REM = 0.85;

function BranchLeafRow({
  branch,
  isLocalOnly,
  depth,
  onSwitch,
  onReveal,
  switching,
  onContextMenu,
}: {
  branch: Branch;
  isLocalOnly: boolean;
  depth: number;
  onSwitch?: (name: string) => void;
  onReveal?: (branch: Branch) => void;
  switching: boolean;
  onContextMenu?: (e: React.MouseEvent, branch: Branch) => void;
}) {
  const aheadBehind =
    branch.ahead || branch.behind
      ? `${branch.ahead ? `↑${branch.ahead}` : ""}${branch.behind ? `↓${branch.behind}` : ""}`
      : "";
  // leaf 名だけ表示（フォルダ部分は親で表現済み）。
  const leafName = branch.name.split("/").pop() ?? branch.name;
  return (
    <div
      className={`flex items-center gap-1.5 py-px pr-2 text-xs leading-5 ${
        branch.isHead
          ? "row-selected font-semibold"
          : onSwitch
            ? "cursor-pointer hover:bg-base-content/10"
            : ""
      } ${switching ? "opacity-50" : ""}`}
      style={{ paddingLeft: `${0.375 + depth * INDENT_REM}rem` }}
      onClick={onReveal ? () => onReveal(branch) : undefined}
      onDoubleClick={onSwitch && !switching ? () => onSwitch(branch.name) : undefined}
      onContextMenu={onContextMenu && !switching ? (e) => onContextMenu(e, branch) : undefined}
      title={
        onSwitch
          ? tr("branchTree.doubleClickToSwitch", branch.name)
          : branch.name + (branch.upstream ? ` → ${branch.upstream}` : "")
      }
      role={onSwitch ? "button" : undefined}
      tabIndex={onSwitch ? 0 : undefined}
      aria-disabled={switching || undefined}
    >
      <span className="w-3 shrink-0 text-center text-[0.65rem]">{branch.isHead ? "●" : ""}</span>
      <span className="flex-1 truncate">{leafName}</span>
      {isLocalOnly && (
        <span
          className="badge badge-ghost shrink-0 px-1 py-0 text-[0.6rem] leading-4 opacity-60"
          title={tr("branchTree.noBranchWithThisNameOn")}
        >
          {tr("branchDiffModal.local")}
        </span>
      )}
      {aheadBehind && <span className="shrink-0 text-[0.65rem] opacity-60">{aheadBehind}</span>}
    </div>
  );
}

export interface BranchTreeProps {
  branches: Branch[];
  remoteBranchNames?: ReadonlySet<string>;
  /** 検索中は全フォルダを強制展開（永続状態を無視）。 */
  searching: boolean;
  /** 折りたたみ状態の localStorage キー（セクションごとに分ける）。 */
  storageKey: string;
  onSwitch?: (name: string) => void;
  /** ブランチ行の単クリック（reveal: グラフをその tip コミットまでスクロール）。 */
  onReveal?: (branch: Branch) => void;
  switching?: boolean;
  onContextMenu?: (e: React.MouseEvent, branch: Branch) => void;
}

/** ブランチ名を "/" でフォルダ化した再帰ツリー。フォルダは折りたたみ可。 */
export function BranchTree({
  branches,
  remoteBranchNames,
  searching,
  storageKey,
  onSwitch,
  onReveal,
  switching = false,
  onContextMenu,
}: BranchTreeProps) {
  const tree = useMemo(() => buildTree(branches), [branches]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed(storageKey));

  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      saveCollapsed(storageKey, next);
      return next;
    });

  // 検索中は全開。通常時は collapsed に無いフォルダを開いた状態にする。
  const isOpen = (path: string) => searching || !collapsed.has(path);

  const renderNodes = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      if (node.type === "leaf") {
        return (
          <BranchLeafRow
            key={`l:${node.branch.name}`}
            branch={node.branch}
            isLocalOnly={node.branch.kind === "localBranch" && !remoteBranchNames?.has(node.branch.name)}
            depth={depth}
            onSwitch={onSwitch}
            onReveal={onReveal}
            switching={switching}
            onContextMenu={onContextMenu}
          />
        );
      }
      const open = isOpen(node.path);
      return (
        <div key={`f:${node.path}`}>
          <button
            type="button"
            className="flex w-full items-center gap-1 py-px pr-2 text-left text-xs leading-5 opacity-80 hover:bg-base-content/10"
            style={{ paddingLeft: `${0.375 + depth * INDENT_REM}rem` }}
            onClick={() => toggle(node.path)}
          >
            <span className="w-3 shrink-0 text-center opacity-70">{open ? "▾" : "▸"}</span>
            <span className="flex-1 truncate font-medium">{node.name}/</span>
          </button>
          {open && renderNodes(node.children, depth + 1)}
        </div>
      );
    });

  return <>{renderNodes(tree, 0)}</>;
}

import { tr } from "../../lib/i18n";
import { activeTab } from "../../lib/workspaceKind";
import { tabKind, tabPath, tabLabels } from "../../lib/workspaceTab";
import { useOpenWorkspace, cancelWorkspaceOpen } from "../hooks/useOpenWorkspace";
import { flushSync } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";

import { workspace } from "../../services";
import { basename } from "../../lib/path";
import { copyText } from "../../lib/clipboard";
import { resolveWebTarget } from "../../lib/remoteUrl";
import {
  addHostMapping,
  buildWebUrl,
} from "../../lib/hostMapping";
import {
  computeTabLayout,
  groupColor,
  moveGroupRun,
  moveTab,
  resolveDrop,
  resolveDropHint,
  type DragSrc,
  type DropHint,
  type DropOp,
  type DropTgt,
} from "../../lib/tabGroups";
import { useAppStore } from "../../store/app";
import { useContextMenu, type ContextMenuItem } from "./ContextMenu";
import { RepoOpenModal } from "./RepoOpenModal";
import { HostMappingDialog } from "./HostMappingDialog";
import { RevealButton } from "./RevealButton";
import { TreeExpandButtons } from "./TreeExpandButtons";

const CloseIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    className="h-3 w-3"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="3"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

function toHexOr(color: string | undefined, fallback = "#888888"): string {
  return color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : fallback;
}

/**
 * リポジトリのタブバー。**連続ランモデル**: グループ順序は別配列でなく `repoTabs`+`assignments`
 * から導出し、同一グループのタブは repoTabs 上で連続する（未分類はグループの左/間/右に自由）。
 * 描画は `computeTabLayout` の型付きアイテムを kind で switch。D&D は (src×tgt) の総当り
 * マトリクス `resolveDrop`/`resolveDropHint`（純関数）で一意に解決する。
 *
 * `orientation`: "top"（水平・畳んだグループはチップのみ）/ "left"（縦・畳むとタブを隠す）。
 * ⚠️ バックエンドは single-active。タブクリックは「切り替え」。
 */
export function RepoTabBar({ orientation }: { orientation: "top" | "left" }) {
  const repoPath = useAppStore(activeTab);
  const repoTabs = useAppStore((s) => s.repoTabs);
  const removeRepoTab = useAppStore((s) => s.removeRepoTab);
  const sortRepoTabs = useAppStore((s) => s.sortRepoTabs);
  const tabGroups = useAppStore((s) => s.tabGroups);
  const assignments = useAppStore((s) => s.tabGroupAssignments);
  const addTabGroup = useAppStore((s) => s.addTabGroup);
  const renameTabGroup = useAppStore((s) => s.renameTabGroup);
  const setTabGroupColor = useAppStore((s) => s.setTabGroupColor);
  const toggleTabGroupCollapsed = useAppStore((s) => s.toggleTabGroupCollapsed);
  const deleteTabGroup = useAppStore((s) => s.deleteTabGroup);
  const assignTabToGroup = useAppStore((s) => s.assignTabToGroup);
  const setAllTabGroupsCollapsed = useAppStore((s) => s.setAllTabGroupsCollapsed);
  const applyTabDnd = useAppStore((s) => s.applyTabDnd);
  const menu = useContextMenu();

  // モーダルの開閉はストア管理（Ctrl+O からも開けるようにするため）。
  const modalOpen = useAppStore((s) => s.repoOpenModalOpen);
  const setModalOpen = useAppStore((s) => s.setRepoOpenModalOpen);
  // 「ブラウザで開く」でホストマッピング未登録のとき出す登録モーダルの状態。
  // guess = 初期表示する web ベース URL（https 推測）、repoPath = 登録後に結合する remote path。
  const [hostDialog, setHostDialog] = useState<{
    host: string;
    repoPath: string;
    guess: string;
  } | null>(null);

  const openWorkspace = useOpenWorkspace();
  const switchToTab = useCallback((path: string) => void openWorkspace(path, "tab"), [openWorkspace]);
  // Ctrl+PageUp/Down（と Alt+[ / Alt+]）でのタブ切替。App 側はカウンタを増やすだけで、
  // 実際の切替はここ（switchToTab を持つ場所）で行う。openRepo を伴う処理なので
  // ストアに持たせず、既存の楽観的切替ロジックを再利用する。
  const tabCycleRequest = useAppStore((s) => s.repoTabCycleRequest);
  const lastCycleRef = useRef(0);
  useEffect(() => {
    if (tabCycleRequest.nonce === 0 || tabCycleRequest.nonce === lastCycleRef.current) return;
    lastCycleRef.current = tabCycleRequest.nonce;
    const tabs = useAppStore.getState().repoTabs;
    const current = activeTab(useAppStore.getState());
    if (tabs.length <= 1) return;
    const idx = current ? tabs.findIndex((p) => p === current) : -1;
    const from = idx >= 0 ? idx : tabCycleRequest.delta > 0 ? -1 : tabs.length;
    const next = Math.min(tabs.length - 1, Math.max(0, from + tabCycleRequest.delta));
    const target = tabs[next];
    if (target && target !== current) switchToTab(target);
  }, [tabCycleRequest, switchToTab]);

  const [dragSrc, setDragSrc] = useState<DragSrc | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const colorInputRef = useRef<HTMLInputElement>(null);
  const colorTargetRef = useRef<string | null>(null);

  const tabs = repoTabs;

  const colorOpts = useMemo(() => {
    const dark =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
        : true;
    return { baseHue: 40, dark };
  }, []);

  const groupIds = useMemo(() => new Set(tabGroups.map((g) => g.id)), [tabGroups]);
  const collapsedSet = useMemo(
    () => new Set(tabGroups.filter((g) => g.collapsed).map((g) => g.id)),
    [tabGroups],
  );
  const layoutItems = useMemo(
    () => computeTabLayout(tabs, assignments, groupIds, collapsedSet),
    [tabs, assignments, groupIds, collapsedSet],
  );

  const colorForGroup = (gid: string): string | undefined => {
    const g = tabGroups.find((x) => x.id === gid);
    return g ? groupColor(g, colorOpts) : undefined;
  };
  const groupById = (gid: string) => tabGroups.find((g) => g.id === gid);

  // ── D&D: マトリクスで一意に解決 ──
  const reset = () => {
    setDragSrc(null);
    setHint(null);
  };
  const applyOp = (op: DropOp) => {
    if (op.type === "moveTab") {
      const r = moveTab(tabs, assignments, op.repoPath, op.toIndex, op.groupId, groupIds);
      applyTabDnd(r.repoTabs, r.assignments);
    } else if (op.type === "moveGroupRun") {
      const nt = moveGroupRun(tabs, assignments, op.groupId, op.toIndex, groupIds);
      applyTabDnd(nt, assignments);
    }
  };
  // ドロップ先要素の矩形とポインタ座標から「前半分(left/上) / 後半分(right/下)」を判定する。
  // ⚠️ currentTarget が null のケースをガード（過去に getBoundingClientRect で落ちた例あり）。
  const halfOf = (e: React.DragEvent): "left" | "right" => {
    const el = e.currentTarget as HTMLElement | null;
    if (!el) return "left";
    const r = el.getBoundingClientRect();
    return orientation === "top"
      ? e.clientX - r.left < r.width / 2
        ? "left"
        : "right"
      : e.clientY - r.top < r.height / 2
        ? "left"
        : "right";
  };
  // 全ドロップ先共通。half（前/後）を都度算出して resolveDrop/Hint に渡す
  // （tab=前後挿入、space=境界の左右、header=half 無視）。
  const dropTargetProps = (tgt: DropTgt) => ({
    "data-reorder-target": "tab",
    onDragOver: (e: React.DragEvent) => {
      if (!dragSrc) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setHint(resolveDropHint(dragSrc, tgt, halfOf(e)));
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragSrc) applyOp(resolveDrop(dragSrc, tgt, halfOf(e)));
      reset();
    },
  });

  // タブ index への挿入ヒント。当たっていれば half（前/後）を返す（無ければ null）。
  const tabInsertHalf = (index: number): "left" | "right" | null =>
    hint?.type === "tabInsert" && hint.index === index ? hint.half : null;
  const groupTargetHi = (gid: string) => hint?.type === "groupTarget" && hint.groupId === gid;
  const spaceHi = (atIndex: number) => hint?.type === "space" && hint.atIndex === atIndex;

  const sortMenuItems: ContextMenuItem[] = [
    { label: tr("repoTabBar.byPathName"), onClick: () => sortRepoTabs("path") },
    { label: tr("repoTabBar.byName"), onClick: () => sortRepoTabs("name") },
  ];

  const openColorPicker = (groupId: string, currentColor: string | undefined) => {
    colorTargetRef.current = groupId;
    const input = colorInputRef.current;
    if (input) {
      input.value = toHexOr(currentColor);
      input.click();
    }
  };

  const headerMenuItems = (
    groupId: string,
    name: string,
    color?: string,
  ): ContextMenuItem[] => [
    {
      label: tr("repoTabBar.rename"),
      onClick: () => {
        setRenamingId(groupId);
        setRenameValue(name);
      },
    },
    { label: tr("repoTabBar.changeColor"), onClick: () => openColorPicker(groupId, color) },
    ...(color ? [{ label: tr("repoTabBar.resetToAutomaticColor"), onClick: () => setTabGroupColor(groupId, undefined) }] : []),
    { label: "", separator: true },
    { label: tr("repoTabBar.deleteGroup"), danger: true, onClick: () => deleteTabGroup(groupId) },
  ];

  const tabMenuItems = (path: string): ContextMenuItem[] => {
    const current = assignments[path];
    const groupSub: ContextMenuItem[] = [
      {
        label: tr("repoTabBar.moveIntoNewGroup"),
        onClick: () => {
          const id = addTabGroup(tr("repoTabBar.group", tabGroups.length + 1));
          assignTabToGroup(path, id);
        },
      },
      ...tabGroups.map((g) => ({
        label: tr("repoTabBar.addTo", g.name),
        onClick: () => assignTabToGroup(path, g.id),
        disabled: current === g.id,
      })),
      ...(current && groupIds.has(current)
        ? [
            { label: "", separator: true },
            { label: tr("repoTabBar.removeFromGroup"), onClick: () => assignTabToGroup(path, null) },
          ]
        : []),
    ];
    return [
      { label: tr("psdLayerPanel.group"), children: groupSub },
      { label: "", separator: true },
      { label: tr("browseExplorer.copyPath"), onClick: () => void copyText(tabPath(path)) },
      { label: tr("browseExplorer.showInFileExplorer"), onClick: () => void revealItemInDir(tabPath(path)).catch(() => {}) },
      ...(tabKind(path) === "repo" ? [
        { label: tr("repoTabBar.openAsFolder"), onClick: () => void openWorkspace(path, "folder") },
        { label: tr("repoTabBar.openInBrowser"), disabled: path !== repoPath, onClick: () => void openInBrowser() },
      ] : []),
    ];
  };

  const openInBrowser = async () => {
    try {
      const remotes = await workspace.remotes();
      const origin = remotes.find((r) => r.name === "origin") ?? remotes[0];
      const target = await resolveWebTarget(origin?.url, (url) => workspace.probeUrl(url));
      if (!target) return;
      if (target.url) await openUrl(target.url);
      else setHostDialog(target);
    } catch {
      // remote 取得/変換/オープンの失敗はサイレント（致命ではない）。
    }
  };

  // 登録モーダルの確定: マッピングを保存してから、そのベース URL で repo ページを開く。
  const confirmHostMapping = async (webBaseUrl: string) => {
    if (!hostDialog) return;
    const { host, repoPath } = hostDialog;
    setHostDialog(null);
    addHostMapping({ host, webBaseUrl });
    try {
      await openUrl(buildWebUrl(webBaseUrl, repoPath));
    } catch {
      // オープン失敗はサイレント（マッピング登録自体は成功として残す）。
    }
  };

  const closeTab = (path: string) => {
    const wasActive = path === repoPath;
    const idx = tabs.indexOf(path);
    if (wasActive) {
      cancelWorkspaceOpen();
      useAppStore.getState().setRepoTransitionPath(null);
    }
    removeRepoTab(path);
    if (wasActive) {
      const remaining = tabs.filter((p) => p !== path);
      const next = remaining[idx] ?? remaining[idx - 1];
      if (next) switchToTab(next);
    }
  };

  const commitRename = (groupId: string) => {
    const v = renameValue.trim();
    if (v) renameTabGroup(groupId, v);
    setRenamingId(null);
  };

  const addButton = (
    <button
      type="button"
      className={
        orientation === "top"
          ? "btn btn-xs btn-primary field-radius-cap ml-1 shrink-0 self-end text-sm font-bold leading-none"
          : "btn btn-sm btn-primary field-radius-cap shrink-0 text-lg font-bold"
      }
      title={tr("repoTabBar.openRepositoryFolderOrFile")}
      aria-label={tr("repoTabBar.openRepositoryFolderOrFile")}
      onClick={() => setModalOpen(true)}
    >
      +
    </button>
  );

  const activeTabRef = useRef<HTMLDivElement>(null);
  const revealButton = (
    <RevealButton
      label={repoPath && tabKind(repoPath) !== "repo" ? tr("repoTabBar.revealActiveTab") : tr("repoTabBar.showOpenRepositories")}
      title={tr("repoTabBar.showOpenTabsExpandGroupsAnd")}
      disabled={!repoPath || !tabs.includes(repoPath)}
      onClick={() => {
        if (!repoPath) return;
        const groupId = assignments[repoPath];
        if (collapsedSet.has(groupId)) {
          // Mount the hidden tab before reading its ref, only on explicit reveal.
          flushSync(() => toggleTabGroupCollapsed(groupId));
        }
        const tab = activeTabRef.current;
        tab?.focus({ preventScroll: true });
        tab?.scrollIntoView({
          block: orientation === "left" ? "center" : "nearest",
          inline: orientation === "top" ? "center" : "nearest",
        });
      }}
    />
  );

  const expandCollapseButtons = (
    <TreeExpandButtons
      label="Repo"
      disabled={tabGroups.length === 0}
      onCollapseAll={() => setAllTabGroupsCollapsed(true)}
      onExpandAll={() => setAllTabGroupsCollapsed(false)}
    />
  );

  const sortButton = (
    <button
      type="button"
      className={`btn btn-xs btn-ghost field-radius-cap shrink-0 text-xs ${orientation === "top" ? "self-end" : ""}`}
      title={tr("repoTabBar.sortTabs")}
      aria-label={tr("repoTabBar.sortTabs")}
      disabled={tabs.length < 2}
      onClick={(e) => menu.open(e, sortMenuItems)}
    >
      {tr("repoTabBar.sort")}
    </button>
  );

  const hiddenColorInput = (
    <input
      ref={colorInputRef}
      type="color"
      className="sr-only"
      aria-hidden
      tabIndex={-1}
      onChange={(e) => {
        if (colorTargetRef.current) setTabGroupColor(colorTargetRef.current, e.target.value);
      }}
    />
  );

  const groupNameNode = (groupId: string, name: string, labelClass = "") =>
    renamingId === groupId ? (
      <input
        className="input input-xs h-5 min-h-0 w-24 px-1"
        autoFocus
        value={renameValue}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setRenameValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commitRename(groupId);
          else if (e.key === "Escape") setRenamingId(null);
        }}
        onBlur={() => commitRename(groupId)}
      />
    ) : (
      <span className={`truncate ${labelClass}`}>{name}</span>
    );

  // ── 個々のアイテム描画（kind で分岐） ──
  const renderTab = (path: string, index: number, gid: string | null) => {
    const active = path === repoPath;
    const accent = gid ? colorForGroup(gid) : undefined;
    const grouped = accent !== undefined;
    const insertHalf = tabInsertHalf(index);
    // 縦: 前=上ボーダー / 後=下ボーダー。横: 前=左ボーダー / 後=右ボーダー。
    const insertClass =
      orientation === "left"
        ? insertHalf === "left"
          ? "border-t-2 border-t-primary"
          : insertHalf === "right"
            ? "border-b-2 border-b-primary"
            : ""
        : insertHalf === "left"
          ? "border-l-2 border-l-primary"
          : insertHalf === "right"
            ? "border-r-2 border-r-primary"
            : "";
    if (orientation === "left") {
      return (
        <div
          key={path}
          ref={active ? activeTabRef : undefined}
          tabIndex={-1}
          aria-current={active ? "true" : undefined}
          data-reorder="tab"
          onDragStart={(e) => {
            setDragSrc({ kind: "tab", repoPath: path });
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", path);
          }}
          onDragEnd={reset}
          {...dropTargetProps({ kind: "tab", index, groupId: gid })}
          className={`group relative flex cursor-grab items-center gap-1 py-1.5 pr-1 text-xs ${grouped ? "border-l-4 pl-6" : "border-l-2 pl-2"} ${
            active ? "bg-base-100 font-semibold" : "hover:bg-base-100/40"
          } ${grouped ? "" : active ? "border-l-primary" : "border-l-transparent"} ${insertClass}`}
          // グループ内タブは常に group 色の太め(4px)左ボーダー＝見出しから続く「連結線」
          // （薄いテーマでも視認できるよう 2px→4px）。
          style={grouped ? { borderLeftColor: accent } : undefined}
          title={tabPath(path)}
          onClick={() => {
            if (!active) switchToTab(path);
          }}
          onContextMenu={(e) => menu.open(e, tabMenuItems(path))}
        >
          {/* グループ内アクティブ: 連結線(4px)のすぐ隣に寄せた primary バー（重ならず密着）。 */}
          {grouped && active && (
            <span className="pointer-events-none absolute inset-y-0 left-1 w-0.5 rounded bg-primary" />
          )}
          <span className={`min-w-0 flex-1 truncate text-left ${active ? "" : "opacity-60"}`}>
            {tabKind(path) !== "repo" && <span aria-label={tabLabels[tabKind(path)]}>{tabKind(path) === "file" ? "▤ " : "📁 "}</span>}{basename(tabPath(path))}
          </span>
          <button
            type="button"
            aria-label={tr("repoTabBar.closeTab")}
            title={tr("repoTabBar.closeTab")}
            className={`shrink-0 rounded p-0.5 leading-none hover:bg-base-content/20 ${active ? "opacity-70" : "opacity-0 group-hover:opacity-70"}`}
            onClick={(e) => {
              e.stopPropagation();
              closeTab(path);
            }}
          >
            <CloseIcon />
          </button>
        </div>
      );
    }
    return (
      <div
        key={path}
        ref={active ? activeTabRef : undefined}
        tabIndex={-1}
        aria-current={active ? "true" : undefined}
        data-reorder="tab"
        onDragStart={(e) => {
          setDragSrc({ kind: "tab", repoPath: path });
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", path);
        }}
        onDragEnd={reset}
        {...dropTargetProps({ kind: "tab", index, groupId: gid })}
        className={`group flex max-w-48 shrink-0 cursor-grab items-center gap-1 border-b-2 py-1 pr-1 pl-3 text-xs ${
          active
            ? "border-b-primary bg-base-100 font-semibold"
            : "border-b-transparent bg-base-300/40 hover:bg-base-100/40"
        } ${insertClass}`}
        style={accent ? { borderTopColor: accent, borderTopWidth: 2 } : undefined}
        title={tabPath(path)}
        onClick={() => {
          if (!active) switchToTab(path);
        }}
        onContextMenu={(e) => menu.open(e, tabMenuItems(path))}
      >
        <span className={`min-w-0 flex-1 truncate text-left ${active ? "" : "opacity-70"}`}>
          {tabKind(path) !== "repo" && <span aria-label={tabLabels[tabKind(path)]}>{tabKind(path) === "file" ? "▤ " : "📁 "}</span>}{basename(tabPath(path))}
        </span>
        <button
          type="button"
          aria-label={tr("repoTabBar.closeTab")}
          title={tr("repoTabBar.closeTab")}
          className={`shrink-0 rounded p-0.5 leading-none hover:bg-base-content/20 ${active ? "opacity-70" : "opacity-0 group-hover:opacity-70"}`}
          onClick={(e) => {
            e.stopPropagation();
            closeTab(path);
          }}
        >
          <CloseIcon />
        </button>
      </div>
    );
  };

  const renderHeader = (gid: string, runStart: number, count: number, collapsed: boolean) => {
    const g = groupById(gid);
    if (!g) return null;
    const color = colorForGroup(gid);
    const ring = groupTargetHi(gid) ? "ring-2 ring-inset ring-primary" : "";
    const common = {
      "data-reorder": renamingId !== gid ? "tab" : undefined,
      onDragStart: (e: React.DragEvent) => {
        setDragSrc({ kind: "group", groupId: gid });
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", gid);
      },
      onDragEnd: reset,
      ...dropTargetProps({ kind: "groupHeader", groupId: gid, runStart }),
      onClick: () => toggleTabGroupCollapsed(gid),
      onContextMenu: (e: React.MouseEvent) => menu.open(e, headerMenuItems(gid, g.name, g.color)),
      title: g.name,
    };
    if (orientation === "left") {
      return (
        <div
          key={`h-${gid}`}
          role="button"
          tabIndex={0}
          {...common}
          // 左端の group 色ボーダー(4px)＝配下タブと同じ x の「連結線」（見出し～子が 1 本に繋がる）。
          className={`flex cursor-grab items-center gap-1 border-b border-l-4 border-base-300/60 bg-base-300/30 px-2 py-1 text-[0.7rem] font-semibold ${ring}`}
          style={{ borderLeftColor: color }}
        >
          <span className="inline-block w-3 shrink-0 text-center opacity-70">{collapsed ? "▸" : "▾"}</span>
          <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
          {groupNameNode(gid, g.name, "min-w-0 flex-1")}
          <span className="badge badge-xs badge-neutral ml-auto shrink-0">{count}</span>
        </div>
      );
    }
    return (
      <div
        key={`h-${gid}`}
        role="button"
        tabIndex={0}
        {...common}
        className={`flex shrink-0 cursor-grab items-center gap-1 self-end rounded-t-md border border-base-300/60 bg-base-300/40 px-2 py-1 text-xs ${ring}`}
        style={{ borderTopColor: color, borderTopWidth: 2 }}
      >
        <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
        {groupNameNode(gid, g.name, "max-w-32 font-semibold")}
        <span className="badge badge-xs badge-neutral shrink-0">{count}</span>
        {/* 水平（top）レイアウト専用: 折りたたむと配下タブが「右へ」現れる並びなので、
            縦(left)レイアウトの ▸(畳)/▾(展開) をそのまま使うと向きが逆に読めてしまう
            （▸ が「展開すると右へ広がる」の意味で使われがちなため）。ここだけ反転する。
            左レイアウトの記号はそのまま（▸=畳/▾=展開）で正しいので触らない。 */}
        <span className="shrink-0 opacity-60">{collapsed ? "▾" : "▸"}</span>
      </div>
    );
  };

  // グループ境界の SpaceTabObject。左右（縦は上下）half でグループ外の左/右へ未分類挿入する
  // （タブ本体へのドロップ＝所属、とは役割が分離）。細い隙間。ドラッグ中は当たった半分を強調。
  const renderSpace = (item: Extract<(typeof layoutItems)[number], { kind: "space" }>) => {
    const idx = item.edge === "left" ? item.runStart : item.runEnd;
    const tgt: DropTgt = { kind: "space", leftIndex: idx, rightIndex: idx };
    const active = spaceHi(idx);
    return (
      <div
        key={`sp-${item.groupId}-${item.edge}`}
        aria-hidden
        {...dropTargetProps(tgt)}
        className={
          orientation === "left"
            ? `mx-1 my-px h-1.5 rounded ${active ? "bg-primary/60" : dragSrc ? "bg-base-content/10" : ""}`
            : `mx-px mb-1 w-1.5 self-stretch rounded ${active ? "bg-primary/60" : dragSrc ? "bg-base-content/10" : ""}`
        }
      />
    );
  };

  // 末尾スペース（最後の要素の右／下）。index = tabs.length に未分類/ラン移動。
  const renderEndSpace = () => {
    if (tabs.length === 0) return null;
    const idx = tabs.length;
    const tgt: DropTgt = { kind: "space", leftIndex: idx, rightIndex: idx };
    const active = spaceHi(idx);
    return (
      <div
        aria-hidden
        {...dropTargetProps(tgt)}
        className={
          orientation === "left"
            ? `min-h-8 ${active ? "border-t-2 border-t-primary" : ""}`
            : `min-w-10 flex-1 self-stretch ${active ? "border-l-2 border-l-primary" : ""}`
        }
      />
    );
  };

  // レイアウトアイテム列（tab / groupHeader / space）を kind で描画。
  const nodes = layoutItems.map((item, index) => {
    if (item.kind === "groupHeader")
      return renderHeader(item.groupId, item.runStart, item.count, item.collapsed);
    if (item.kind === "space") {
      // The larger end drop target already handles this insertion index.
      if (index === layoutItems.length - 1 && item.edge === "right" && item.runEnd === tabs.length) return null;
      return renderSpace(item);
    }
    return renderTab(item.repoPath, item.index, item.groupId);
  });

  if (orientation === "left") {
    return (
      <div className="flex min-h-0 flex-1 flex-col border-r border-base-300 bg-base-200">
        {menu.element}
        {hiddenColorInput}
        {/* + と最初のタブの間に現在位置 → 全折りたたみ/全展開 → 並び替え。 */}
        <div className="flex flex-wrap items-center gap-1 p-1.5">
          {addButton}
          {revealButton}
          {expandCollapseButtons}
          {sortButton}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tabs.length === 0 && <p className="px-3 py-2 text-xs opacity-60">{tr("repoTabBar.noTabs")}</p>}
          {nodes}
          {renderEndSpace()}
        </div>
        <RepoOpenModal onOpenPath={openWorkspace} open={modalOpen} onClose={() => setModalOpen(false)} />
        {hostDialog && (
          <HostMappingDialog
            host={hostDialog.host}
            initialWebBaseUrl={hostDialog.guess}
            onConfirm={(url) => void confirmHostMapping(url)}
            onCancel={() => setHostDialog(null)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex items-end gap-1">
      {menu.element}
      {hiddenColorInput}
      {addButton}
      {revealButton}
      {expandCollapseButtons}
      <div
        className="no-scrollbar flex min-w-0 flex-1 items-end gap-1 overflow-x-auto overflow-y-hidden pt-1"
        onWheel={(e) => {
          if (e.deltaY === 0) return;
          e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {tabs.length === 0 && (
          <span className="self-center px-2 text-xs opacity-60">{tr("repoTabBar.noTabs")}</span>
        )}
        {nodes}
        {renderEndSpace()}
      </div>

      {sortButton}

      <RepoOpenModal onOpenPath={openWorkspace} open={modalOpen} onClose={() => setModalOpen(false)} />
      {hostDialog && (
        <HostMappingDialog
          host={hostDialog.host}
          initialWebBaseUrl={hostDialog.guess}
          onConfirm={(url) => void confirmHostMapping(url)}
          onCancel={() => setHostDialog(null)}
        />
      )}
    </div>
  );
}

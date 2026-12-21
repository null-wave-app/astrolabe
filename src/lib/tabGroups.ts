import { pathKey } from "./path";

/**
 * リポジトリタブのグループ化の永続化 + 色ヘルパ。
 * repoTabsPosition.ts と同型（pure / framework-agnostic、localStorage）。
 */

export interface TabGroup {
  id: string;
  name: string;
  /** 明示的な色（CSS color 文字列。例 "#88aaff"）。未指定なら色相回転で自動。 */
  color?: string;
  /** 折りたたみ（永続化）。 */
  collapsed: boolean;
  /**
   * 自動色を決める安定キー（生成時に採番して永続）。array index ではなくこれを使うので、
   * 並べ替え/削除しても各グループの自動色は変わらない。旧データで欠けていたら移行時に採番。
   */
  colorIndex: number;
}

const GROUPS_KEY = "gitgui.tabGroups";
const ASSIGN_KEY = "gitgui.tabGroupAssignments";

/** 自動色のベース色相（テーマ primary が拾えないときのフォールバック＝金系）。 */
const AUTO_BASE_HUE = 40;
/** グループ index ごとの色相回転量（度）。 */
const HUE_STEP = 55;

// 読み込み時のゆるい型（colorIndex は旧データで欠けうる → 移行 assignColorIndices で埋める）。
type StoredGroup = Omit<TabGroup, "colorIndex"> & { colorIndex?: number };

function isStoredGroup(v: unknown): v is StoredGroup {
  if (typeof v !== "object" || v === null) return false;
  const g = v as Record<string, unknown>;
  return (
    typeof g.id === "string" &&
    typeof g.name === "string" &&
    typeof g.collapsed === "boolean" &&
    (g.color === undefined || typeof g.color === "string") &&
    (g.colorIndex === undefined || typeof g.colorIndex === "number")
  );
}

/** 新規グループに採番する colorIndex（既存の最大 + 1、無ければ 0）。安定した色キー。 */
export function nextColorIndex(groups: readonly { colorIndex?: number }[]): number {
  let max = -1;
  for (const g of groups) {
    if (typeof g.colorIndex === "number" && g.colorIndex > max) max = g.colorIndex;
  }
  return max + 1;
}

/**
 * 旧データ（colorIndex 欠け）に、現在の並び順で colorIndex を採番して埋める純関数。
 * 既に colorIndex を持つグループはそのまま（固定）、欠けているものだけ「次の番号」を順に付与。
 */
export function assignColorIndices(groups: readonly StoredGroup[]): TabGroup[] {
  const used = new Set<number>();
  for (const g of groups) if (typeof g.colorIndex === "number") used.add(g.colorIndex);
  let counter = 0;
  const take = (): number => {
    while (used.has(counter)) counter++;
    used.add(counter);
    return counter;
  };
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    color: g.color,
    collapsed: g.collapsed,
    colorIndex: typeof g.colorIndex === "number" ? g.colorIndex : take(),
  }));
}

export function getTabGroups(): TabGroup[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(GROUPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 欠けた colorIndex はロード時に採番して埋める（以降固定）。
    return assignColorIndices(parsed.filter(isStoredGroup));
  } catch {
    return [];
  }
}

export function setTabGroups(groups: TabGroup[]): TabGroup[] {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(GROUPS_KEY, JSON.stringify(groups));
  }
  return groups;
}

export function getTabGroupAssignments(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(ASSIGN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function setTabGroupAssignments(a: Record<string, string>): Record<string, string> {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(ASSIGN_KEY, JSON.stringify(a));
  }
  return a;
}

/**
 * 保存済みのタブグループ割当を、現在も意味のあるパスとグループだけに絞る。
 *
 * グループ自体（名前・色・折りたたみ状態）と、既存グループへのRepo割当は履歴設定として
 * 残す。Open一覧や最近リストから一時的に消えたRepoでも、再オープン時に所属を復元するため。
 * ただし削除済みグループへの参照だけは描画不能なので落とす。knownPaths は旧呼び出し側との
 * 互換のため受け取るが、Repo履歴を不必要に消さないよう判定には使わない。
 */
export function reconcileTabGroupAssignments(
  assignments: Record<string, string>,
  knownPaths: ReadonlySet<string>,
  existingGroupIds: ReadonlySet<string>,
): Record<string, string> {
  void knownPaths;
  const next: Record<string, string> = {};
  for (const [path, groupId] of Object.entries(assignments)) {
    if (existingGroupIds.has(groupId)) next[path] = groupId;
  }
  return next;
}

/** assignments から path に対応するキーを探す。完全一致を優先し、次に pathKey 一致を使う。 */
function assignmentKeyForPath(path: string, assignments: Record<string, string>): string | null {
  if (typeof assignments[path] === "string") return path;
  const key = pathKey(path);
  if (!key) return null;
  for (const candidate of Object.keys(assignments)) {
    if (pathKey(candidate) === key) return candidate;
  }
  return null;
}

/**
 * 復元する repoTabs に合わせて assignment のキー表記を現在の path 表記へ寄せる。
 * repoTabs に含まれない最近Repoの割当は保持するため、再オープン時のグループ復元を壊さない。
 * 同一場所を指す slash/case 違いの重複タブは最初の表記を正として1つに統合する。
 */
export function normalizeTabGroupAssignmentsForPaths(
  repoTabs: readonly string[],
  assignments: Record<string, string>,
  existing: ReadonlySet<string>,
): { repoTabs: string[]; assignments: Record<string, string> } {
  const nextAssignments = { ...assignments };
  const migrated = new Set<string>();
  const uniquePaths: string[] = [];
  const seenPaths = new Set<string>();

  for (const path of repoTabs) {
    if (typeof path !== "string") continue;
    const normalized = pathKey(path);
    if (!normalized) {
      uniquePaths.push(path);
      continue;
    }
    if (seenPaths.has(normalized)) continue;
    seenPaths.add(normalized);
    uniquePaths.push(path);
    if (migrated.has(normalized)) continue;
    migrated.add(normalized);

    const key = assignmentKeyForPath(path, nextAssignments);
    if (!key) continue;
    const groupId = nextAssignments[key];
    for (const candidate of Object.keys(nextAssignments)) {
      if (pathKey(candidate) === normalized) delete nextAssignments[candidate];
    }
    if (existing.has(groupId)) nextAssignments[path] = groupId;
  }

  return {
    repoTabs: normalizeContiguity(uniquePaths, nextAssignments, existing),
    assignments: nextAssignments,
  };
}

/**
 * 新しく開くRepoを、保存済みの所属グループがあればそのラン末尾へ挿入する。
 * 未分類Repoは従来どおり末尾へ追加する。入力配列/mapは変更しない。
 * 同一Repoの表記違いが既存タブにあれば、現在の path 表記へ置き換えて重複を防ぐ。
 */
export function insertRepoTabWithGroup(
  repoTabs: readonly string[],
  assignments: Record<string, string>,
  path: string,
  existing: ReadonlySet<string>,
): { repoTabs: string[]; assignments: Record<string, string> } {
  const normalized = normalizeTabGroupAssignmentsForPaths(repoTabs, assignments, existing);
  const nextAssignments = { ...normalized.assignments };
  const assignmentKey = assignmentKeyForPath(path, nextAssignments);
  const groupId = assignmentKey ? nextAssignments[assignmentKey] : undefined;

  // 新しい表記を正とし、同一 path の古い表記キーを統合する。
  for (const candidate of Object.keys(nextAssignments)) {
    if (pathKey(candidate) === pathKey(path)) delete nextAssignments[candidate];
  }
  if (groupId && existing.has(groupId)) nextAssignments[path] = groupId;

  const samePathKey = pathKey(path);
  const firstExisting = normalized.repoTabs.findIndex((candidate) => pathKey(candidate) === samePathKey);
  const withoutExisting = normalized.repoTabs.filter((candidate) => pathKey(candidate) !== samePathKey);
  const effectiveGroup = groupId && existing.has(groupId) ? groupId : null;

  if (effectiveGroup === null) {
    const nextTabs = withoutExisting.slice();
    const insertAt = firstExisting < 0
      ? nextTabs.length
      : Math.min(firstExisting, nextTabs.length);
    nextTabs.splice(insertAt, 0, path);
    return { repoTabs: nextTabs, assignments: nextAssignments };
  }

  let insertAt = withoutExisting.length;
  for (let i = 0; i < withoutExisting.length; i++) {
    if (effectiveGroupId(withoutExisting[i], nextAssignments, existing) === effectiveGroup) {
      insertAt = i + 1;
    }
  }
  const nextTabs = withoutExisting.slice();
  nextTabs.splice(insertAt, 0, path);
  return {
    repoTabs: normalizeContiguity(nextTabs, nextAssignments, existing),
    assignments: nextAssignments,
  };
}

/** 衝突しにくいグループ ID。 */
export function newGroupId(): string {
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 配列の from 番目を to 番目へ移動した新しい配列を返す純関数（グループ並べ替え等に使う）。
 * index が範囲外 or from===to のときは元配列の浅いコピーをそのまま返す（no-op）。
 */
export function moveItem<T>(arr: readonly T[], from: number, to: number): T[] {
  const n = arr.length;
  const next = arr.slice();
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

// ── 連続ラン・モデル（ブラウザのタブグループ方式） ─────────────────────
// グループの並び順は別配列を持たず、`repoTabs` + `assignments` から導出する。
// 不変条件: 同じグループのタブは repoTabs 上で連続する。

/** repoTabs の 1 要素の実効グループ id（存在しない group 割当は未分類扱い）。 */
export function effectiveGroupId(
  path: string,
  assignments: Record<string, string>,
  existing: ReadonlySet<string>,
): string | null {
  const key = assignmentKeyForPath(path, assignments);
  const g = key ? assignments[key] : undefined;
  return g && existing.has(g) ? g : null;
}

/** 描画用の型付きアイテム（1 パス走査の出力。kind で switch 描画）。 */
export type TabItem =
  | { kind: "tab"; repoPath: string; index: number; groupId: string | null }
  | { kind: "groupHeader"; groupId: string; runStart: number; count: number; collapsed: boolean }
  // グループ境界のドロップ用スペース。edge=left は見出しの手前、right はラン最右の右側。
  // runStart/runEnd はそのランの repoTabs 範囲 [runStart, runEnd)（＝境界の挿入 index）。
  | { kind: "space"; groupId: string; edge: "left" | "right"; runStart: number; runEnd: number };

/**
 * repoTabs を 1 パス走査して描画用の型付きアイテム列を返す純関数。
 * グループの連続ランに入るたびに groupHeader を 1 回出し、続く同一グループのタブをその配下に
 * （collapsed のランは header のみでタブは省く）。未分類タブはインライン。連続していない同一
 * グループが混じっていても run 単位で頑健に処理する。
 */
export function computeTabLayout(
  repoTabs: readonly string[],
  assignments: Record<string, string>,
  existing: ReadonlySet<string>,
  collapsed: ReadonlySet<string> = new Set(),
): TabItem[] {
  const items: TabItem[] = [];
  // 見出し重複防止: 万一同一 group が連続していない（＝非連続な旧データ）でランが複数現れても、
  // 見出し＋境界スペースは初出の 1 回だけ出す。2 回目以降のランは header 無しの「継続」タブ扱い
  // にして、見出し／React key の重複を防ぐ（連続化マイグレーションと二重の防御）。
  const headerEmitted = new Set<string>();
  let i = 0;
  while (i < repoTabs.length) {
    const path = repoTabs[i];
    // 壊れた/stale な非文字列エントリは飛ばす（basename 等での undefined.split を防ぐ防御）。
    if (typeof path !== "string") {
      i++;
      continue;
    }
    const gid = effectiveGroupId(path, assignments, existing);
    if (gid === null) {
      items.push({ kind: "tab", repoPath: path, index: i, groupId: null });
      i++;
      continue;
    }
    let j = i;
    while (j < repoTabs.length && effectiveGroupId(repoTabs[j], assignments, existing) === gid) j++;
    const isCollapsed = collapsed.has(gid);
    const first = !headerEmitted.has(gid);
    if (first) {
      headerEmitted.add(gid);
      // 見出し手前の境界スペース → 見出し（初出の 1 回だけ）。
      const previous = items[items.length - 1];
      if (previous?.kind !== "space" || previous.runEnd !== i) {
        items.push({ kind: "space", groupId: gid, edge: "left", runStart: i, runEnd: j });
      }
      items.push({ kind: "groupHeader", groupId: gid, runStart: i, count: j - i, collapsed: isCollapsed });
    }
    if (!isCollapsed) {
      for (let k = i; k < j; k++) {
        if (typeof repoTabs[k] === "string")
          items.push({ kind: "tab", repoPath: repoTabs[k], index: k, groupId: gid });
      }
    }
    if (first) items.push({ kind: "space", groupId: gid, edge: "right", runStart: i, runEnd: j });
    i = j;
  }
  return items;
}

// ── D&D: (ドラッグ元 × ドロップ先) 総当りマトリクス（純粋関数） ──────────

export type DragSrc = { kind: "tab"; repoPath: string } | { kind: "group"; groupId: string };

export type DropHalf = "left" | "right";

export type DropTgt =
  | { kind: "tab"; index: number; groupId: string | null }
  | { kind: "groupHeader"; groupId: string; runStart: number }
  // 境界スペース。leftIndex/rightIndex は半分ごとの挿入 index（未分類側）。末尾ゾーンにも使う。
  | { kind: "space"; leftIndex: number; rightIndex: number };

export type DropOp =
  | { type: "moveTab"; repoPath: string; toIndex: number; groupId: string | null }
  | { type: "moveGroupRun"; groupId: string; toIndex: number }
  | { type: "noop" };

/** space の当たっている半分（left/right）に対応する挿入 index。 */
function spaceIndex(tgt: Extract<DropTgt, { kind: "space" }>, half: DropHalf): number {
  return half === "left" ? tgt.leftIndex : tgt.rightIndex;
}

/** tab ターゲットの挿入 index。left(前半分)=そのタブの前 / right(後半分)=そのタブの後ろ(+1)。 */
function tabInsertIndex(index: number, half: DropHalf): number {
  return half === "left" ? index : index + 1;
}

/**
 * ドロップの意味を (src × tgt) の全組合せで一意に決める純関数。分岐を散らさず表で網羅する:
 *  tab × tab        → moveTab（tgt タブの前/後へ＝所属はそのタブのグループ）
 *  tab × groupHeader→ moveTab（そのグループのラン先頭へ＝所属）
 *  tab × space      → moveTab（未分類で境界の半分に応じた位置へ＝吸い込まれない）
 *  group × tab      → moveGroupRun（そのタブの前/後へラン移動）
 *  group × header   → moveGroupRun（そのランの位置へ／自分自身なら noop）
 *  group × space    → moveGroupRun（境界の半分に応じた位置へ）
 * half は tab/space ターゲットで「前(left/上) / 後(right/下)」を切り替える。
 */
export function resolveDrop(src: DragSrc, tgt: DropTgt, half: DropHalf = "left"): DropOp {
  if (src.kind === "tab") {
    switch (tgt.kind) {
      case "tab":
        return {
          type: "moveTab",
          repoPath: src.repoPath,
          toIndex: tabInsertIndex(tgt.index, half),
          groupId: tgt.groupId,
        };
      case "groupHeader":
        return { type: "moveTab", repoPath: src.repoPath, toIndex: tgt.runStart, groupId: tgt.groupId };
      case "space":
        return { type: "moveTab", repoPath: src.repoPath, toIndex: spaceIndex(tgt, half), groupId: null };
    }
  }
  // src.kind === "group"
  switch (tgt.kind) {
    case "tab":
      return { type: "moveGroupRun", groupId: src.groupId, toIndex: tabInsertIndex(tgt.index, half) };
    case "groupHeader":
      return src.groupId === tgt.groupId
        ? { type: "noop" }
        : { type: "moveGroupRun", groupId: src.groupId, toIndex: tgt.runStart };
    case "space":
      return { type: "moveGroupRun", groupId: src.groupId, toIndex: spaceIndex(tgt, half) };
  }
}

export type DropHint =
  // タブの前/後（half）に挿入線を出す（グループ色）。
  | { type: "tabInsert"; index: number; half: DropHalf; groupId: string | null }
  | { type: "groupTarget"; groupId: string } // グループにリング（所属/並べ替え先）
  | { type: "space"; atIndex: number; half: DropHalf } // 境界スペースの当たった半分に挿入線
  | { type: "none" };

/** ホバー中に「どこへ落ちると何が起きるか」を一意に表す表示ヒント（resolveDrop と同じ表）。 */
export function resolveDropHint(src: DragSrc, tgt: DropTgt, half: DropHalf = "left"): DropHint {
  if (tgt.kind === "space") {
    return { type: "space", atIndex: spaceIndex(tgt, half), half };
  }
  if (tgt.kind === "tab") {
    // group src / tab src どちらでも、当たったタブの前/後に挿入線（所属は resolveDrop 側）。
    return { type: "tabInsert", index: tgt.index, half, groupId: src.kind === "tab" ? tgt.groupId : null };
  }
  // tgt.kind === "groupHeader"
  return src.kind === "group" && src.groupId === tgt.groupId
    ? { type: "none" }
    : { type: "groupTarget", groupId: tgt.groupId };
}

/**
 * グループのタブが連続になるよう repoTabs を正規化する純関数。
 * 各グループは「最初に現れたメンバーの位置」に、メンバーを元の相対順で 1 ブロックに寄せる。
 * 未分類タブは元の相対位置のまま。どんな移動の後でも不変条件を回復できる。
 */
export function normalizeContiguity(
  repoTabs: readonly string[],
  assignments: Record<string, string>,
  existing: ReadonlySet<string>,
): string[] {
  const result: string[] = [];
  const emitted = new Set<string>();
  for (const p of repoTabs) {
    const gid = effectiveGroupId(p, assignments, existing);
    if (gid === null) {
      result.push(p);
    } else if (!emitted.has(gid)) {
      emitted.add(gid);
      for (const q of repoTabs) {
        if (effectiveGroupId(q, assignments, existing) === gid) result.push(q);
      }
    }
    // 既出グループのメンバーはスキップ（ブロックとして先に emit 済み）。
  }
  return result;
}

/**
 * タブ `path` を targetIndex（現 repoTabs への insert-before 位置 0..len）へ移動し、
 * groupId（null で未分類）を割り当てた新しい {repoTabs, assignments} を返す純関数。
 * 最後に normalizeContiguity を掛けて連続不変条件を保証する。
 */
export function moveTab(
  repoTabs: readonly string[],
  assignments: Record<string, string>,
  path: string,
  targetIndex: number,
  groupId: string | null,
  existing: ReadonlySet<string>,
): { repoTabs: string[]; assignments: Record<string, string> } {
  const from = repoTabs.indexOf(path);
  if (from < 0) return { repoTabs: repoTabs.slice(), assignments: { ...assignments } };

  const asn = { ...assignments };
  if (groupId === null) delete asn[path];
  else asn[path] = groupId;

  const arr = repoTabs.slice();
  arr.splice(from, 1);
  let idx = targetIndex;
  if (from < targetIndex) idx--; // 削除で 1 つ詰まる分を補正
  idx = Math.max(0, Math.min(idx, arr.length));
  arr.splice(idx, 0, path);

  return { repoTabs: normalizeContiguity(arr, asn, existing), assignments: asn };
}

/**
 * グループ `groupId` のラン全体を targetIndex（現 repoTabs への insert-before 位置）へ移動した
 * 新しい repoTabs を返す純関数（見出しドラッグ用）。normalizeContiguity で連続を保証。
 */
export function moveGroupRun(
  repoTabs: readonly string[],
  assignments: Record<string, string>,
  groupId: string,
  targetIndex: number,
  existing: ReadonlySet<string>,
): string[] {
  const members = repoTabs.filter((p) => effectiveGroupId(p, assignments, existing) === groupId);
  if (members.length === 0) return repoTabs.slice();
  const rest = repoTabs.filter((p) => effectiveGroupId(p, assignments, existing) !== groupId);
  // targetIndex より前にある「非メンバー」の数 = rest への挿入位置。
  let insertPos = 0;
  for (let i = 0; i < targetIndex && i < repoTabs.length; i++) {
    if (effectiveGroupId(repoTabs[i], assignments, existing) !== groupId) insertPos++;
  }
  const arr = [...rest.slice(0, insertPos), ...members, ...rest.slice(insertPos)];
  return normalizeContiguity(arr, assignments, existing);
}

/**
 * colorIndex 番目のグループの自動色（色相回転）。テーマ基準色相 baseHue 自身に埋もれないよう
 * 起点を 1 つずらす: `hue = baseHue + (colorIndex + 1) * 55°`。最初のグループから十分に判別できる。
 * 明度 L はライト/ダークで見やすい 2 段（dark=明るめ / light=暗め）。純関数（テスト可能）。
 */
export function autoGroupColor(colorIndex: number, baseHue: number = AUTO_BASE_HUE, dark = true): string {
  const h = (((baseHue + (colorIndex + 1) * HUE_STEP) % 360) + 360) % 360;
  const l = dark ? 62 : 42;
  return `hsl(${h} 55% ${l}%)`;
}

/**
 * グループの表示色。明示 color があればそれ、無ければ安定キー colorIndex に応じた自動色。
 * colorIndex は生成時に確定・永続するので、並べ替え/削除で他グループの色は変わらない。
 */
export function groupColor(
  group: Pick<TabGroup, "color" | "colorIndex">,
  opts?: { baseHue?: number; dark?: boolean },
): string {
  if (group.color) return group.color;
  return autoGroupColor(group.colorIndex ?? 0, opts?.baseHue, opts?.dark);
}

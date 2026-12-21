/**
 * 閲覧モード Explorer ツリーの「展開状態」を表す純粋ロジック。Monaco・Tauri・zustand 非依存で
 * 単体テストできる。ツリーは子を遅延取得する（開いたフォルダのぶんだけ browse_list_dir を
 * 叩く）ため、「全展開」で未読み込みの子孫を即座に列挙することはできない。そこで展開状態を
 * 個々のフォルダの useState に閉じ込めず、共有の 2 つのマップで表現し、ノードが描画された
 * その場で（＝遅延ロードのタイミングで）自分の開閉を判定できるようにする。
 *
 * 状態は 2 つのマップで表す:
 *  - self:    そのフォルダ「単体」の明示的な開閉（通常クリックで付く。子孫には波及しない）。
 *  - cascade: そのフォルダ「以下（自分＋全子孫）」の既定の開閉（Alt+クリック / 全展開・全折りたたみ）。
 *
 * あるパスの開閉は次の優先順で決まる:
 *  1. self にそのパスの明示指定があればそれを使う（通常クリックが最優先）。
 *  2. なければ、そのパスの「自分または祖先」に当たる cascade 指定のうち最も深い（＝最も具体的な）
 *     ものを使う。
 *  3. どれも無ければ既定は「閉じ」。
 *
 * この設計により、全展開は cascade に空文字（ルート）を 1 つ置くだけで表現でき、未読み込みの
 * 子孫も描画された瞬間に「開き」と判定され、そこで初めて遅延ロードが走る（＝一括で全走査しない）。
 */

export interface BrowseTreeState {
  /** フォルダ単体の明示的な開閉（通常クリック由来）。子孫へは波及しない。 */
  self: Map<string, boolean>;
  /** フォルダ以下（自分＋全子孫）の既定の開閉（Alt+クリック / 全展開・全折りたたみ由来）。 */
  cascade: Map<string, boolean>;
}

/** 初期状態（すべて折りたたみ）。 */
export function emptyBrowseTree(): BrowseTreeState {
  return { self: new Map(), cascade: new Map() };
}

/**
 * `ancestor` が `node` の「自分または祖先」かどうか。相対パスは "/" 区切り前提。
 * ルート（""）は全パスの祖先とみなす。
 */
export function isWithin(ancestor: string, node: string): boolean {
  if (ancestor === "") return true;
  return node === ancestor || node.startsWith(`${ancestor}/`);
}

/** 指定フォルダ（相対パス）が今開いているか。優先順は本ファイル冒頭の規約どおり。 */
export function isDirOpen(path: string, state: BrowseTreeState): boolean {
  const selfState = state.self.get(path);
  if (selfState !== undefined) return selfState;

  // path の「自分または祖先」に当たる cascade 指定のうち、最も深い（キーが最長の）ものを採用する。
  let best: string | null = null;
  for (const key of state.cascade.keys()) {
    if (isWithin(key, path) && (best === null || key.length > best.length)) {
      best = key;
    }
  }
  return best === null ? false : state.cascade.get(best)!;
}

/**
 * 通常クリック: そのフォルダ「単体」の開閉をトグルする（子孫には波及しない）。
 * このフォルダに残っている cascade 指定は消す（古い Alt 展開が、閉じてから開き直したときに
 * 子孫へ再波及して驚かせるのを防ぐ）。
 */
export function toggleDir(state: BrowseTreeState, path: string): BrowseTreeState {
  const next = !isDirOpen(path, state);
  const self = new Map(state.self);
  self.set(path, next);
  let cascade = state.cascade;
  if (cascade.has(path)) {
    cascade = new Map(cascade);
    cascade.delete(path);
  }
  return { self, cascade };
}

/**
 * Alt+クリック: そのフォルダ以下（自分＋全子孫）を一律に開閉する。現在の開閉を反転させた状態を
 * サブツリー全体の cascade 既定として敷き、サブツリー内に残っている個別指定（self / より深い
 * cascade）は消して「まっさら」にする。未読み込みの子孫も、描画された時点でこの cascade に従う。
 */
export function toggleDirRecursive(state: BrowseTreeState, path: string): BrowseTreeState {
  const target = !isDirOpen(path, state);

  const self = new Map<string, boolean>();
  for (const [key, value] of state.self) {
    if (!isWithin(path, key)) self.set(key, value);
  }
  const cascade = new Map<string, boolean>();
  for (const [key, value] of state.cascade) {
    if (!isWithin(path, key)) cascade.set(key, value);
  }
  cascade.set(path, target);
  return { self, cascade };
}

/**
 * 全展開: ルート（""）に「開き」の cascade を 1 つ置く。これで全フォルダが「開き」と判定され、
 * 各ノードは描画されるたびに自分の子を遅延ロードする（初回に全走査はしない）。self は破棄。
 */
export function expandAll(): BrowseTreeState {
  return { self: new Map(), cascade: new Map([["", true]]) };
}

/** 全折りたたみ: すべての状態を捨てて初期状態（既定＝閉じ）に戻す。 */
export function collapseAll(): BrowseTreeState {
  return emptyBrowseTree();
}

/**
 * グラフのコミット検索/フィルタ用の pure ヘルパ。
 *
 * 対応する条件（すべて任意・後方互換）:
 *   - メッセージ（grep）／作者（author）／パス（path）
 *   - 期間 since / until（git が解釈できる日付・相対表記）
 *   - 内容検索 pickaxe（-S/-G）と pickaxeMode
 *   - リネーム追従 follow（path 単一のときのみ意味を持つ）
 *
 * 状態自体は CommitGraphPanel 側のローカル state（+ 検索モーダルのドラフト）で持つ。
 * store/app.ts は同時に別 agent（ファイル履歴モーダル）が編集中のため、ここでは
 * 触れず、この検索機能は完全にローカル状態 + このファイルの pure 関数だけで完結
 * させる（commitColumns.ts と同じ「衝突回避のため独立モジュールに置く」方針）。
 *
 * 検索条件は非永続（セッション内のみ）。ページ再読み込みやリポジトリ切り替えで
 * リセットされてよい想定。
 *
 * CommitSearchFilters のフィールド名は WorkspaceService の LogOptions と 1:1 で
 * 揃えてある。呼び出し側（useLogQuery）は `...filters` をそのまま LogOptions に
 * 展開できる（余計なマッピング層を挟まない）。
 */

/** pickaxe（内容検索）のモード。
 *  addRemove=-S（その語が登場/消滅したコミット）／modify=-G（書き換え含め触れた全コミット）。 */
export type PickaxeMode = "addRemove" | "modify";

/** バックエンドの LogOptions（の検索系サブセット）にそのまま渡せる、正規化済みフィルタ。
 * 値なし = そのフィールドは絞り込まない（undefined）。 */
export interface CommitSearchFilters {
  /** メッセージ検索（grep） */
  grep?: string;
  /** 作者名/メールの部分一致 */
  author?: string;
  /** パス絞り込み */
  path?: string;
  /** 期間 since（例 "2024-01-01" / "2 weeks ago"） */
  since?: string;
  /** 期間 until */
  until?: string;
  /** pickaxe 内容検索の語（空 = 無効） */
  pickaxe?: string;
  /** pickaxe のモード（pickaxe が有効なときのみ意味を持つ） */
  pickaxeMode?: PickaxeMode;
  /** リネーム追従（git log --follow）。path が単一のときのみ有効 */
  follow?: boolean;
  /** 正規表現モード（grep/author を -E 拡張正規表現に、pickaxe -S を --pickaxe-regex に）。
   *  単独では絞り込みにならない修飾子。 */
  regex?: boolean;
}

/** 検索モーダルの入力欄が持つ生の値（trim 前・空文字/デフォルト許容）。 */
export interface CommitSearchInput {
  message: string;
  author: string;
  path: string;
  since: string;
  until: string;
  pickaxe: string;
  pickaxeMode: PickaxeMode;
  follow: boolean;
  regex: boolean;
}

export const EMPTY_COMMIT_SEARCH_INPUT: CommitSearchInput = {
  message: "",
  author: "",
  path: "",
  since: "",
  until: "",
  pickaxe: "",
  pickaxeMode: "addRemove",
  follow: false,
  regex: false,
};

/** 前後空白を落とし、空文字は undefined にする。
 * "" と undefined の両方が「フィルタなし」を意味する状態を残すと、query key の
 * 同一性判定や「フィルタが有効か」の判定がぶれるため、ここで一本化する。 */
function normalize(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 検索モーダルの生入力を、useLogQuery / LogOptions にそのまま渡せる filters に変換する。
 *
 * pickaxeMode と follow は「単独では絞り込みにならない修飾子」なので、それぞれ
 * 対応する主条件（pickaxe の語 / path）が有効なときにだけ載せる。これにより、
 * pickaxe を空にした状態でモードだけ変えても filters は等価（＝ hasActiveCommitSearch
 * や query key に影響しない）に保たれる。 */
export function toCommitSearchFilters(input: CommitSearchInput): CommitSearchFilters {
  const path = normalize(input.path);
  const pickaxe = normalize(input.pickaxe);
  const grep = normalize(input.message);
  const author = normalize(input.author);
  return {
    grep,
    author,
    path,
    since: normalize(input.since),
    until: normalize(input.until),
    pickaxe,
    // pickaxe の語があるときだけモードを載せる（既定 addRemove も含め明示的に渡す）。
    pickaxeMode: pickaxe ? input.pickaxeMode : undefined,
    // follow は path があるときだけ意味を持つ（--follow は単一 path 前提）。
    follow: path && input.follow ? true : undefined,
    // regex は grep/author/pickaxe を正規表現化する修飾子。それらの主条件が
    // 1 つでもあるときだけ載せる（単独では意味を持たず、query key もぶらさない）。
    regex: input.regex && (grep || author || pickaxe) ? true : undefined,
  };
}

/** いずれかの「絞り込み条件」が有効かどうか。ヘッダーの件数表示（絞り込み中は分母の
 * totalCount を隠す/ラベルを変える）や 🔍 ボタンのアクティブ表示の出し分けに使う。
 *
 * pickaxeMode / follow は修飾子なので単独ではカウントしない（toCommitSearchFilters が
 * 主条件なしのときは undefined に落とすため、ここに現れることも無い）。 */
export function hasActiveCommitSearch(filters: CommitSearchFilters): boolean {
  return Boolean(
    filters.grep ||
      filters.author ||
      filters.path ||
      filters.since ||
      filters.until ||
      filters.pickaxe,
  );
}

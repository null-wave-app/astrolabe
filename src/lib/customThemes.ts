// ユーザー定義の DaisyUI テーマ（追加登録）。
//
// DaisyUI v5 のテーマは `[data-theme="<name>"]` に CSS 変数を並べた CSS に過ぎないので、
// ビルド時に @plugin で焼く以外に、実行時に <style> を挿すだけでも増やせる。
//
// 登録の入口は **DaisyUI の theme-generator（https://daisyui.com/theme-generator/）が
// 出す `@plugin "daisyui/theme" { ... }` ブロックの貼り付け**。生成器の出力は色だけでなく
// 角丸・ボーダー幅・depth/noise まで含むので、`--` で始まる宣言は全部そのまま取り込む
// （固定の色リストだけ見ていると生成器の出力を取りこぼす）。

export interface CustomTheme {
  /** テーマ名（data-theme の値）。英数字・ハイフン・アンダースコアのみ。 */
  name: string;
  /** 暗い配色か（color-scheme に反映。ブラウザ既定 UI の色に効く）。 */
  dark: boolean;
  /** CSS 変数名（`--color-primary` 等）→ 値。生成器の出力をそのまま保持する。 */
  vars: Record<string, string>;
}

const STORAGE_KEY = "gitgui.customThemes";
/** 生成した CSS を流し込む <style> の id。 */
const STYLE_ELEMENT_ID = "astrolabe-custom-themes";

/**
 * テーマ名として許すか。`data-theme` の属性値かつ CSS セレクタに入るので、
 * 引用符やブラケットを含む名前を弾いて注入事故を防ぐ。
 */
export function isValidThemeName(name: string): boolean {
  return /^[A-Za-z0-9_-]{1,32}$/.test(name);
}

/** CSS 変数名として許すか（`--` 始まりの英数字とハイフンのみ）。 */
function isSafeVarName(name: string): boolean {
  return /^--[A-Za-z0-9-]{1,64}$/.test(name);
}

/** CSS 値として許すか（宣言やブロックを閉じる文字を弾く最小限の検査）。 */
function isSafeValue(value: string): boolean {
  return value.length <= 128 && !/[;{}<>]/.test(value);
}

/**
 * カスタムテーマ定義から CSS を生成する（純関数）。
 *
 * 名前が不正なテーマは丸ごと捨て、変数名/値が不正なものだけを個別に捨てる。
 * `color-scheme` も出して DaisyUI 側の明暗前提とブラウザ既定 UI を揃える。
 */
export function cssForCustomThemes(themes: readonly CustomTheme[]): string {
  const blocks: string[] = [];
  for (const theme of themes) {
    if (!isValidThemeName(theme.name)) continue;
    const lines: string[] = [`  color-scheme: ${theme.dark ? "dark" : "light"};`];
    for (const [key, value] of Object.entries(theme.vars ?? {})) {
      if (!isSafeVarName(key)) continue;
      if (typeof value !== "string" || value.trim() === "" || !isSafeValue(value)) continue;
      lines.push(`  ${key}: ${value.trim()};`);
    }
    blocks.push(`[data-theme="${theme.name}"] {\n${lines.join("\n")}\n}`);
  }
  return blocks.join("\n\n");
}

/**
 * DaisyUI の theme-generator が出す `@plugin "daisyui/theme" { ... }` ブロックを取り込む。
 *
 * `name` と `color-scheme` は専用に扱い、`--` 宣言は全部拾う。
 * `default` / `prefersdark` は実行時登録では意味を持たないので無視する
 * （既定テーマは本アプリの設定側で決まる）。
 * 解釈できなければ null（呼び出し側がエラー表示する）。
 */
export function parseDaisyThemeBlock(input: string): CustomTheme | null {
  // 波括弧の中身だけを対象にする。`@plugin ...` 行が無い素の宣言列も受ける。
  const braced = input.match(/\{([\s\S]*)\}/);
  const body = braced ? braced[1] : input;

  const nameMatch = body.match(/name:\s*["']?([A-Za-z0-9_-]+)["']?\s*;/);
  const name = nameMatch?.[1];
  if (!name || !isValidThemeName(name)) return null;

  const schemeMatch = body.match(/color-scheme:\s*["']?(light|dark)["']?\s*;/i);
  const dark = (schemeMatch?.[1] ?? "").toLowerCase() === "dark";

  const vars: Record<string, string> = {};
  for (const m of body.matchAll(/(--[A-Za-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const key = m[1].trim();
    const value = m[2].trim();
    if (!isSafeVarName(key) || value === "" || !isSafeValue(value)) continue;
    vars[key] = value;
  }
  if (Object.keys(vars).length === 0) return null;

  return { name, dark, vars };
}

/** 保存済みのカスタムテーマ一覧（壊れた保存値は空扱い）。 */
export function getCustomThemes(): CustomTheme[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is CustomTheme => {
      if (typeof t !== "object" || t === null) return false;
      const c = t as CustomTheme;
      return typeof c.name === "string" && isValidThemeName(c.name) && typeof c.vars === "object";
    });
  } catch {
    return [];
  }
}

/** 保存して即座に反映する。 */
export function setCustomThemes(themes: CustomTheme[]): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(themes));
  }
  applyCustomThemes(themes);
}

/**
 * 生成した CSS を <style> に流し込む（無ければ作る）。
 * DaisyUI のビルド済み CSS より後に挿さるので、同名テーマがあれば上書きになる。
 */
export function applyCustomThemes(themes: readonly CustomTheme[] = getCustomThemes()): void {
  if (typeof document === "undefined") return;
  let el = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ELEMENT_ID;
    document.head.appendChild(el);
  }
  el.textContent = cssForCustomThemes(themes);
}

/** 同名テーマを置き換えつつ追加する（同じ名前を貼り直したら上書き）。 */
export function upsertCustomTheme(
  themes: readonly CustomTheme[],
  theme: CustomTheme,
): CustomTheme[] {
  const idx = themes.findIndex((t) => t.name.toLowerCase() === theme.name.toLowerCase());
  if (idx < 0) return [...themes, theme];
  const next = themes.slice();
  next[idx] = theme;
  return next;
}

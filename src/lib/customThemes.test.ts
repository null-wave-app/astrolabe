import { describe, expect, it } from "vitest";

import {
  cssForCustomThemes,
  isValidThemeName,
  parseDaisyThemeBlock,
  upsertCustomTheme,
  type CustomTheme,
} from "./customThemes";

/** DaisyUI theme-generator の実出力（そのまま貼り付ける想定のもの）。 */
const GENERATED = `
@plugin "daisyui/theme" {
  name: "sickup";
  default: false;
  prefersdark: false;
  color-scheme: "light";
  --color-base-100: oklch(97% 0.013 17.38);
  --color-base-content: oklch(80% 0.114 19.571);
  --color-primary: oklch(80% 0.105 251.813);
  --color-primary-content: oklch(28% 0.091 267.935);
  --color-error: oklch(64% 0.246 16.439);
  --radius-selector: 1rem;
  --radius-field: 1rem;
  --radius-box: 1rem;
  --size-selector: 0.25rem;
  --size-field: 0.25rem;
  --border: 1px;
  --depth: 0;
  --noise: 0;
}
`;

describe("isValidThemeName", () => {
  it("英数字・ハイフン・アンダースコアを許す", () => {
    expect(isValidThemeName("my-theme")).toBe(true);
    expect(isValidThemeName("Theme_1")).toBe(true);
  });

  it("空・長すぎ・記号入りは弾く（CSS セレクタと data-theme に入るため）", () => {
    expect(isValidThemeName("")).toBe(false);
    expect(isValidThemeName("a".repeat(33))).toBe(false);
    expect(isValidThemeName('bad"name')).toBe(false);
    expect(isValidThemeName("bad name")).toBe(false);
  });
});

describe("parseDaisyThemeBlock", () => {
  it("theme-generator の出力から名前・明暗・全変数を取り込む", () => {
    const t = parseDaisyThemeBlock(GENERATED);
    expect(t).not.toBeNull();
    expect(t!.name).toBe("sickup");
    expect(t!.dark).toBe(false); // color-scheme: "light"
    // 色だけでなく角丸・border・depth/noise まで拾う（生成器が出すため）。
    expect(t!.vars["--color-primary"]).toBe("oklch(80% 0.105 251.813)");
    expect(t!.vars["--radius-box"]).toBe("1rem");
    expect(t!.vars["--border"]).toBe("1px");
    expect(t!.vars["--depth"]).toBe("0");
    expect(t!.vars["--noise"]).toBe("0");
  });

  it("default / prefersdark は取り込まない（実行時登録では意味を持たない）", () => {
    const t = parseDaisyThemeBlock(GENERATED);
    expect(Object.keys(t!.vars).some((k) => k.includes("default"))).toBe(false);
    expect(Object.keys(t!.vars).some((k) => k.includes("prefersdark"))).toBe(false);
  });

  it("color-scheme: dark は dark=true になる", () => {
    const t = parseDaisyThemeBlock(`{ name: "d"; color-scheme: "dark"; --color-primary: #fff; }`);
    expect(t?.dark).toBe(true);
  });

  it("@plugin 行が無い素の宣言列でも受ける", () => {
    const t = parseDaisyThemeBlock(`name: "bare"; --color-primary: #123456;`);
    expect(t?.name).toBe("bare");
    expect(t?.vars["--color-primary"]).toBe("#123456");
  });

  it("引用符なしの name も受ける", () => {
    expect(parseDaisyThemeBlock(`{ name: plain; --color-primary: #fff; }`)?.name).toBe("plain");
  });

  it("name が無い / 不正なら null", () => {
    expect(parseDaisyThemeBlock(`{ --color-primary: #fff; }`)).toBeNull();
    expect(parseDaisyThemeBlock(`{ name: "bad name"; --color-primary: #fff; }`)).toBeNull();
  });

  it("変数が1つも無ければ null（貼り間違いを弾く）", () => {
    expect(parseDaisyThemeBlock(`{ name: "empty"; color-scheme: "dark"; }`)).toBeNull();
  });

  it("空文字・無関係な文字列は null", () => {
    expect(parseDaisyThemeBlock("")).toBeNull();
    expect(parseDaisyThemeBlock("hello world")).toBeNull();
  });
});

describe("cssForCustomThemes", () => {
  it("data-theme セレクタと変数を出す", () => {
    const css = cssForCustomThemes([parseDaisyThemeBlock(GENERATED)!]);
    expect(css).toContain('[data-theme="sickup"]');
    expect(css).toContain("color-scheme: light;");
    expect(css).toContain("--color-primary: oklch(80% 0.105 251.813);");
    expect(css).toContain("--radius-box: 1rem;");
  });

  it("名前が不正なテーマは丸ごと捨てる（注入防止）", () => {
    const css = cssForCustomThemes([
      { name: 'x"] { color: red } [data-theme="y', dark: true, vars: { "--color-primary": "#fff" } },
    ]);
    expect(css).toBe("");
  });

  it("値に CSS 構文を差し込もうとしたらその変数だけ捨てる", () => {
    const css = cssForCustomThemes([
      {
        name: "t",
        dark: true,
        vars: { "--color-primary": "#fff; } body { display: none", "--color-accent": "#00ff00" },
      },
    ]);
    expect(css).not.toContain("display: none");
    expect(css).toContain("--color-accent: #00ff00;");
  });

  it("変数名が不正なものは捨てる", () => {
    const css = cssForCustomThemes([
      { name: "t", dark: true, vars: { "color-primary": "#fff", "--ok": "#000000" } },
    ]);
    expect(css).not.toContain("color-primary: #fff");
    expect(css).toContain("--ok: #000000;");
  });

  it("空配列は空文字（<style> を空にできる）", () => {
    expect(cssForCustomThemes([])).toBe("");
  });
});

describe("upsertCustomTheme", () => {
  const a: CustomTheme = { name: "a", dark: true, vars: { "--color-primary": "#111111" } };

  it("新しい名前なら追加する", () => {
    const b: CustomTheme = { name: "b", dark: false, vars: {} };
    expect(upsertCustomTheme([a], b).map((t) => t.name)).toEqual(["a", "b"]);
  });

  it("同名（大小無視）は置き換える＝貼り直しで更新できる", () => {
    const a2: CustomTheme = { name: "A", dark: false, vars: { "--color-primary": "#222222" } };
    const next = upsertCustomTheme([a], a2);
    expect(next).toHaveLength(1);
    expect(next[0].vars["--color-primary"]).toBe("#222222");
  });
});

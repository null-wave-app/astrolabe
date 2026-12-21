import { tr } from "../../lib/i18n";
import { useState } from "react";

import {
  getCustomThemes,
  parseDaisyThemeBlock,
  setCustomThemes,
  upsertCustomTheme,
  type CustomTheme,
} from "../../lib/customThemes";
import { applyTheme, THEMES, type ThemeName } from "./theme";

const GENERATOR_URL = "https://daisyui.com/theme-generator/";

/**
 * カスタム DaisyUI テーマの登録。
 *
 * 配色そのものは DaisyUI 公式の theme-generator で作るのが早いので、ここでは
 * **その出力（`@plugin "daisyui/theme" { ... }`）を貼り付けて取り込む**だけにしている。
 * 生成器は色に加えて角丸・ボーダー幅・depth/noise も出すので、それらもそのまま反映される。
 *
 * DaisyUI v5 のテーマは `[data-theme="<name>"]` に CSS 変数を並べた CSS に過ぎないため、
 * 実行時に <style> を挿すだけでビルトインと同じように使える（lib/customThemes.ts）。
 */
export function CustomThemeEditor({
  currentTheme,
  onThemeChange,
}: {
  currentTheme: ThemeName;
  /** テーマを切り替えたとき（取り込み直後に適用する等）に親へ通知する。 */
  onThemeChange: (theme: ThemeName) => void;
}) {
  const [themes, setThemes] = useState<CustomTheme[]>(() => getCustomThemes());
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const persist = (next: CustomTheme[]) => {
    setThemes(next);
    setCustomThemes(next); // 保存 + <style> 再生成（即反映）
  };

  const importFromText = () => {
    const parsed = parseDaisyThemeBlock(text);
    if (!parsed) {
      setError(
        tr("customThemeEditor.couldNotReadItPasteTheme"),
      );
      return;
    }
    setError(null);
    // 同名は置き換える（貼り直しで更新できる）。
    persist(upsertCustomTheme(themes, parsed));
    setText("");
    // 取り込んだ直後に適用して見た目を確認できるようにする。
    applyTheme(parsed.name);
    onThemeChange(parsed.name);
  };

  const remove = (name: string) => {
    persist(themes.filter((t) => t.name !== name));
    // 使用中のテーマを消したら既定へ戻す（存在しない data-theme を残さない）。
    if (currentTheme === name) {
      applyTheme(THEMES[0]);
      onThemeChange(THEMES[0]);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-semibold opacity-70">{tr("customThemeEditor.customTheme")}</div>
      <p className="text-xs opacity-60">
        {tr("customThemeEditor.daisyuiS")}{" "}
        <button
          type="button"
          className="link link-primary"
          onClick={() => void openGenerator()}
          title={GENERATOR_URL}
        >
          {tr("customThemeEditor.themeGenerator")}
        </button>{" "}
        {tr("customThemeEditor.toCreateAPaletteThenUse")} <code className="font-mono">@plugin &quot;daisyui/theme&quot;</code>{" "}
        {tr("customThemeEditor.pasteTheBlockForHereAs")}
      </p>

      <textarea
        className="textarea textarea-bordered h-28 w-full font-mono text-xs"
        placeholder={'@plugin "daisyui/theme" {\n  name: "mytheme";\n  color-scheme: "dark";\n  --color-base-100: oklch(...);\n  ...\n}'}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn btn-xs btn-primary"
          disabled={text.trim() === ""}
          onClick={importFromText}
        >
          {tr("customThemeEditor.importPastedContent")}
        </button>
        {error && <span className="text-xs text-error">{error}</span>}
      </div>

      {themes.length === 0 ? (
        <p className="text-xs opacity-50">{tr("customThemeEditor.noCustomThemesYet")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          {themes.map((theme) => (
            <div
              key={theme.name}
              className="flex items-center gap-2 rounded-md border border-base-300 px-2 py-1"
            >
              <span className="flex-1 truncate font-mono text-xs">{theme.name}</span>
              <span className="shrink-0 text-xs opacity-50">
                {theme.dark ? "dark" : "light"} / {Object.keys(theme.vars).length} {tr("customThemeEditor.variables")}
              </span>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                title={tr("customThemeEditor.applyAndPreviewThisTheme")}
                onClick={() => {
                  applyTheme(theme.name);
                  onThemeChange(theme.name);
                }}
              >
                {tr("customThemeEditor.apply")}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost text-error"
                title={tr("customThemeEditor.deleteThisTheme")}
                onClick={() => remove(theme.name)}
              >
                {tr("customThemeEditor.delete")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 既定ブラウザで theme-generator を開く。アプリ内 webview で開くと戻れなくなるため
 * 外部ブラウザに投げる（tauri-plugin-opener）。失敗時は何もしない（URL は title に出ている）。
 */
async function openGenerator(): Promise<void> {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(GENERATOR_URL);
  } catch {
    // Tauri 外 / プラグイン未使用時は何もしない。
  }
}

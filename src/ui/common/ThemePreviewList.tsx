import { tr } from "../../lib/i18n";
import { allThemeNames, type ThemeName } from "./theme";

/**
 * DaisyUI テーマのプレビューピッカー（theme-controller 風）。
 * 各行に data-theme を当て、そのテーマ自身の bg-base-100 / text-base-content と
 * 4 色スウォッチ（primary/secondary/accent/neutral）を出す。クリックで onChange。
 */
export function ThemePreviewList({
  value,
  onChange,
}: {
  value: ThemeName;
  onChange: (t: ThemeName) => void;
}) {
  return (
    <div className="max-h-64 overflow-y-auto rounded-md border border-base-300">
      {allThemeNames().map((t) => {
        const active = t === value;
        return (
          <button
            key={t}
            type="button"
            data-theme={t}
            aria-pressed={active}
            onClick={() => onChange(t)}
            className={`flex w-full items-center gap-2 border-b border-base-300 bg-base-100 px-3 py-2 text-left text-base-content last:border-b-0 hover:brightness-110 ${
              active ? "outline outline-2 -outline-offset-2 outline-primary" : ""
            }`}
          >
            <span className="w-4 shrink-0 text-center text-primary">{active ? "✓" : ""}</span>
            <span className="flex-1 truncate text-sm font-medium capitalize">{t}</span>
            <span className="flex shrink-0 gap-1">
              <span title={tr("themePreviewList.primaryColors")} className="h-4 w-3 rounded-sm bg-primary" />
              <span title={tr("themePreviewList.secondary")} className="h-4 w-3 rounded-sm bg-secondary" />
              <span title={tr("themePreviewList.accentColor")} className="h-4 w-3 rounded-sm bg-accent" />
              <span title={tr("themePreviewList.neutralColors")} className="h-4 w-3 rounded-sm bg-neutral" />
            </span>
          </button>
        );
      })}
    </div>
  );
}

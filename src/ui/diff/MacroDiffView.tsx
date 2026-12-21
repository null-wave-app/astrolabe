import { tr } from "../../lib/i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import type { FileContent, MacroModule } from "../../domain/diff";
import { MonacoDiffSurface, listMonacoLanguages } from "../../surfaces/MonacoDiffSurface";
import { getMacroLanguage, setMacroLanguage } from "../../lib/macroLanguage";

interface ModuleTab {
  name: string;
  changed: boolean;
}

/**
 * VBA マクロ（モジュール）の差分ビュー。既定は「変更のあるモジュールだけ」を一覧し、
 * `[変更のみ | 全部]` トグルで全モジュール（名前の和集合）へ切替できる。選択モジュールの
 * old.source vs new.source を Monaco テキスト差分（side-by-side 固定）で表示する。
 * 既存 `MonacoDiffSurface` を再利用（マウントで生成・アンマウントで dispose）。
 * 片側にしか無いモジュールは空文字（＝追加/削除としてそのまま差分表示）。
 */
export function MacroDiffView({
  oldMacros,
  newMacros,
  mode = "diff",
}: {
  oldMacros: MacroModule[];
  newMacros: MacroModule[];
  mode?: "diff" | "browse";
}) {
  const browsing = mode === "browse";
  // モジュール名の和集合（old 順を優先、new のみを末尾に）。変更判定は素の source 差。
  const moduleTabs: ModuleTab[] = useMemo(() => {
    const order: string[] = [];
    for (const m of oldMacros) if (!order.includes(m.name)) order.push(m.name);
    for (const m of newMacros) if (!order.includes(m.name)) order.push(m.name);
    return order.map((name) => {
      const o = oldMacros.find((m) => m.name === name);
      const n = newMacros.find((m) => m.name === name);
      return { name, changed: (o?.source ?? "") !== (n?.source ?? "") };
    });
  }, [oldMacros, newMacros]);

  const [showAll, setShowAll] = useState(browsing); // 閲覧は全件、差分は変更のみ
  const changedCount = useMemo(() => moduleTabs.filter((t) => t.changed).length, [moduleTabs]);
  const visibleTabs = useMemo(
    () => (browsing || showAll ? moduleTabs : moduleTabs.filter((t) => t.changed)),
    [browsing, showAll, moduleTabs],
  );

  const [selected, setSelected] = useState<string | null>(null);
  // 構文ハイライト言語（永続化）。既定 "vb"。候補は Monaco 登録の全言語（C#/PHP 等含む）。
  const [language, setLanguage] = useState<string>(getMacroLanguage);
  const languageOptions = useMemo(() => listMonacoLanguages(), []);
  const languageListId = useId();

  // 選択が未設定 or 表示対象外になったら、最初の（変更）モジュールを既定選択に。
  useEffect(() => {
    if (selected && visibleTabs.some((t) => t.name === selected)) return;
    const firstChanged = visibleTabs.find((t) => t.changed);
    setSelected(firstChanged?.name ?? visibleTabs[0]?.name ?? null);
  }, [visibleTabs, selected]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);

  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    surface.setSideBySide(!browsing);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, [browsing]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    if (!selected) {
      surface.showEmpty(
        browsing
          ? tr("macroDiffView.noMacros")
          : changedCount === 0
            ? tr("macroDiffView.noMacroDifferencesSelectAllTo")
            : tr("macroDiffView.selectAModule"),
      );
      return;
    }
    const o = oldMacros.find((m) => m.name === selected);
    const n = newMacros.find((m) => m.name === selected);
    const mkFC = (text: string): FileContent => ({
      path: `${selected}.bas`,
      text,
      encoding: "utf-8",
      isBinary: false,
      omitted: false,
    });
    if (browsing) {
      surface.showFile(mkFC(n?.source ?? o?.source ?? ""), {
        readOnly: true,
        languageId: language,
      });
    } else {
      surface.showDiff(mkFC(o?.source ?? ""), mkFC(n?.source ?? ""), {
        ignoreTrimWhitespace: false,
        hideUnchangedRegions: false,
        languageId: language,
      });
    }
  }, [browsing, selected, changedCount, oldMacros, newMacros, language]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* ── モジュール選択: ☰ ドロップダウン + [変更のみ|全部] + 横スクロールするタブ帯 ── */}
      {moduleTabs.length > 0 && (
        <div className="flex items-center gap-1 border-b border-base-300 px-1 py-1">
          <div className="dropdown dropdown-start shrink-0">
            <div
              tabIndex={0}
              role="button"
              aria-label={tr("macroDiffView.moduleList")}
              title={tr("macroDiffView.moduleList")}
              className="btn btn-square btn-ghost btn-sm border border-base-300 text-base"
            >
              ☰
            </div>
            <ul
              tabIndex={0}
              className="menu dropdown-content menu-xs z-30 mt-1 max-h-72 w-52 flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 p-1 shadow"
            >
              {visibleTabs.map((t) => (
                <li key={t.name}>
                  <button
                    type="button"
                    className={selected === t.name ? "active" : ""}
                    onClick={() => {
                      setSelected(t.name);
                      (document.activeElement as HTMLElement | null)?.blur();
                    }}
                  >
                    {!browsing && t.changed && <span className="text-warning">●</span>}
                    <span className="truncate">{t.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {/* 変更のみ / 全部 トグル（既定=変更のみ）。 */}
          {!browsing && (
            <div className="join shrink-0">
              <button
                type="button"
                aria-pressed={!showAll}
                className={`join-item btn btn-xs ${!showAll ? "btn-primary" : "btn-ghost border border-base-300"}`}
                onClick={() => setShowAll(false)}
              >
                {tr("macroDiffView.changesOnly")}
              </button>
              <button
                type="button"
                aria-pressed={showAll}
                className={`join-item btn btn-xs ${showAll ? "btn-primary" : "btn-ghost border border-base-300"}`}
                onClick={() => setShowAll(true)}
              >
                {tr("macroDiffView.all")}
              </button>
            </div>
          )}

          {/* 構文ハイライト言語（VBA=vb 既定。.bas は拡張子判定で plaintext になるため明示指定）。
              Combobox（input + datalist）で Monaco 登録言語を候補表示・入力で絞り込み。C#/PHP 等も可。 */}
          <input
            list={languageListId}
            aria-label={tr("languagePicker.syntaxHighlightingLanguage")}
            title={tr("macroDiffView.syntaxHighlightingLanguageFilterByTyping")}
            className="input input-xs w-28 shrink-0 border border-base-300"
            value={language}
            onChange={(e) => setLanguage(setMacroLanguage(e.target.value))}
          />
          <datalist id={languageListId}>
            {languageOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </datalist>

          <div role="tablist" className="tabs tabs-box flex-nowrap overflow-x-auto">
            {visibleTabs.map((t) => (
              <button
                key={t.name}
                type="button"
                role="tab"
                className={`tab tab-sm whitespace-nowrap ${selected === t.name ? "tab-active" : ""}`}
                onClick={() => setSelected(t.name)}
              >
                {!browsing && t.changed ? "● " : ""}
                {t.name}
              </button>
            ))}
          </div>
        </div>
      )}

      <div ref={containerRef} className="relative min-h-0 flex-1" />
    </div>
  );
}

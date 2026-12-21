import { useRef, useState } from "react";

import {
  activeLocale,
  exportTemplate,
  getPreference,
  listPacks,
  registerPack,
  removePack,
  setPreference,
  totalKeys,
  tr,
} from "../../lib/i18n";

type LanguagePack = { locale: string; name: string; author?: string; count: number };
const LANGUAGE_FILE_ACCEPT = ".json,application/json";

function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function percent(count: number, total: number): number { return total <= 0 ? 0 : Math.min(100, Math.floor((count / total) * 100)); }

function downloadText(filename: string, contents: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([contents], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Save through Tauri's picker when available; use a browser download elsewhere. */
async function saveTemplateFile(contents: string, filename: string): Promise<void> {
  const runningInTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (!runningInTauri) {
    downloadText(filename, contents);
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("write_language_template", { contents });
  } catch (cause) {
    throw new Error(tr("language.saveFailed") + " " + message(cause));
  }
}

function PackRow({ pack, onUpdate, onRemove }: { pack: LanguagePack; onUpdate: (locale: string) => void; onRemove: (locale: string) => void; }) {
  const coverage = percent(pack.count, totalKeys);
  return (
    <li className="flex flex-col gap-1 rounded-md border border-base-300 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{pack.name}</span>
        <code className="shrink-0 text-xs opacity-60">{pack.locale}</code>
        <button type="button" className="btn btn-xs btn-outline" onClick={() => onUpdate(pack.locale)}>{tr("language.update")}</button>
        <button type="button" className="btn btn-xs btn-ghost text-error" onClick={() => onRemove(pack.locale)} aria-label={`${tr("language.delete")} ${pack.name}`}>{tr("language.delete")}</button>
      </div>
      <div className="flex items-center gap-2 text-xs opacity-70"><span>{pack.author || tr("language.unknownAuthor")}</span><span className="ml-auto tabular-nums">{pack.count}/{totalKeys} ({coverage}%)</span></div>
      <progress className="progress progress-primary h-1.5 w-full" value={coverage} max={100} />
    </li>
  );
}

export function LanguageSettings() {
  const pickerRef = useRef<HTMLInputElement>(null);
  const [selectedPreference, setSelectedPreference] = useState(() => getPreference());
  const [replaceLocale, setReplaceLocale] = useState<string | undefined>();
  const [json, setJson] = useState("");
  const [packs, setPacks] = useState<LanguagePack[]>(() => listPacks());
  const [templateLocale, setTemplateLocale] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => setPacks(listPacks());
  const selectPreference = (locale: string) => {
    try { setPreference(locale); setSelectedPreference(locale); setError(null); setNotice(tr("language.restartNotice")); }
    catch (cause) { setError(message(cause)); }
  };
  const importPack = (contents: string, replacement = replaceLocale) => {
    if (!contents.trim()) return;
    try { const locale = registerPack(contents, replacement); refresh(); setJson(""); setReplaceLocale(undefined); setError(null); setNotice(tr("language.imported", locale)); }
    catch (cause) { setError(message(cause)); }
  };
  const openPicker = (locale?: string) => { setReplaceLocale(locale); setError(null); pickerRef.current?.click(); };
  const onFileChange = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError(tr("language.fileTooLarge"));
      if (pickerRef.current) pickerRef.current.value = "";
      return;
    }
    try { importPack(await file.text()); }
    catch (cause) { setError(message(cause)); }
    finally { if (pickerRef.current) pickerRef.current.value = ""; }
  };
  const deletePack = (locale: string) => {
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      try {
        if (!window.confirm(tr("language.confirmDelete", locale))) return;
      } catch {
        // Some browser test environments do not implement confirm.
      }
    }
    try { removePack(locale); refresh(); setSelectedPreference(getPreference()); if (locale === templateLocale) setTemplateLocale(""); if (locale === replaceLocale) setReplaceLocale(undefined); setError(null); setNotice(tr("language.deleted", locale)); }
    catch (cause) { setError(message(cause)); }
  };
  const downloadTemplate = async () => { const contents = exportTemplate(templateLocale || undefined); await saveTemplateFile(contents, `language-template${templateLocale ? `-${templateLocale}` : "-en"}.json`); };

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{tr("language.title")}</h3>
        <p className="text-xs opacity-70">{tr("language.description")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm" htmlFor="language-preference">{tr("language.preference")}</label>
          <select id="language-preference" className="select select-sm select-bordered" value={selectedPreference} onChange={(event) => selectPreference(event.target.value)}>
            <option value="system">{tr("language.system")}</option><option value="en">English</option><option value="ja">日本語</option>
            {packs.filter((pack) => pack.locale !== "en" && pack.locale !== "ja").map((pack) => <option key={pack.locale} value={pack.locale}>{pack.name} ({pack.locale})</option>)}
          </select>
          <span className="text-xs opacity-60">{tr("language.active", activeLocale)}</span>
        </div>
        {notice && <p className="text-xs text-success">{notice}</p>}
        {error && <p role="alert" className="text-xs text-error">{error}</p>}
      </section>

      <section className="flex flex-col gap-2 border-t border-base-300 pt-3">
        <div className="flex items-center gap-2"><h4 className="flex-1 text-sm font-semibold">{tr("language.packs")}</h4><span className="text-xs opacity-60">{tr("language.totalKeys", totalKeys)}</span></div>
        {packs.length === 0 ? <p className="text-xs opacity-60">{tr("language.noPacks")}</p> : <ul className="flex flex-col gap-2">{packs.map((pack) => <PackRow key={pack.locale} pack={pack} onUpdate={openPicker} onRemove={deletePack} />)}</ul>}
        <div className="flex flex-wrap gap-2"><button type="button" className="btn btn-sm btn-primary" onClick={() => openPicker()}>{tr("language.addFile")}</button><input ref={pickerRef} type="file" accept={LANGUAGE_FILE_ACCEPT} className="hidden" onChange={(event) => void onFileChange(event.target.files?.[0])} /></div>
        <textarea className="textarea textarea-bordered h-28 w-full font-mono text-xs" value={json} onChange={(event) => setJson(event.target.value)} placeholder={tr("language.jsonPlaceholder")} aria-label={tr("language.jsonInput")} />
        <div className="flex items-center gap-2"><button type="button" className="btn btn-sm btn-outline" disabled={!json.trim()} onClick={() => importPack(json)}>{replaceLocale ? tr("language.updateFromText", replaceLocale) : tr("language.addFromText")}</button>{replaceLocale && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setReplaceLocale(undefined)}>{tr("language.cancelUpdate")}</button>}</div>
      </section>

      <p className="text-xs opacity-70">{tr("language.instructions")}</p>
      <section className="flex flex-wrap items-center gap-2 border-t border-base-300 pt-3">
        <label className="text-sm" htmlFor="language-template-locale">{tr("language.template")}</label>
        <select id="language-template-locale" className="select select-sm select-bordered" value={templateLocale} onChange={(event) => setTemplateLocale(event.target.value)}>
          <option value="">{tr("language.templateEnglish")}</option>{packs.map((pack) => <option key={pack.locale} value={pack.locale}>{tr("language.templateMissing", pack.name)}</option>)}
        </select>
        <button type="button" className="btn btn-sm btn-outline" onClick={() => void downloadTemplate().catch((cause) => setError(message(cause)))}>{tr("language.export")}</button>
      </section>
    </div>
  );
}


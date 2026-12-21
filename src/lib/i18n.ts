import jaGit from "./gitErrors.ja.json";
import enGit from "./gitErrors.en.json";
import jaUI from "./ui.ja.json";
import enUI from "./ui.en.json";
import jaSettings from "./langSettings.ja.json";
import enSettings from "./langSettings.en.json";

const ja = {
  ...jaGit, ...jaUI, ...jaSettings,
  "pack.invalid": "言語パックの形式が正しくありません。名前、言語コードと翻訳を確認してください。",
  "pack.exists": "登録済みの言語です。更新を選んでください。",
  "pack.mismatch": "更新先と言語コードが一致しません。",
  "pack.reserved": "内蔵言語とシステム設定は置き換えられません。",
  "pack.noKeys": "利用可能な翻訳がありません。",
  "pack.slot": "置換文字が一致しません: {0}",
  "pack.storage": "言語設定を保存できませんでした。空き容量を確認してください。",
  "pack.tooLarge": "言語ファイルの上限は 2 MiB です。",
};
type Key = keyof typeof ja;
const en: Record<Key, string> = {
  ...enGit, ...enUI, ...enSettings,
  "pack.invalid": "Invalid language pack. Check the name, language code and translations.",
  "pack.exists": "This language is already installed. Choose Update instead.",
  "pack.mismatch": "The language code must match the pack being updated.",
  "pack.reserved": "Built-in languages and system settings cannot be replaced.",
  "pack.noKeys": "No usable translations found.",
  "pack.slot": "Placeholder mismatch in {0}",
  "pack.storage": "Could not save language settings. Check available storage.",
  "pack.tooLarge": "Language files are limited to 2 MiB.",
};
const keys = Object.keys(ja) as Key[];
export const totalKeys = keys.length;
type Pack = {
  locale: string;
  name: string;
  author?: string;
  fallback: "en" | "ja";
  translations: Partial<Record<Key, string>>;
};
const prefKey = "gitgui.language";
const prefix = "gitgui.languagePack.";
function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { throw new Error(tr("pack.storage")); }
}
function slots(value: string) {
  return (value.match(/\{\d+\}/g) ?? []).sort().join(",");
}
function parsePack(json: string, strict: boolean): Pack {
  const invalid = () => new Error(strict ? tr("pack.invalid") : "Invalid language pack");
  if (json.length > 2097152 || new TextEncoder().encode(json).length > 2097152)
    throw new Error(strict ? tr("pack.tooLarge") : "Language pack too large");
  let data;
  try { data = JSON.parse(json.replace(/^\uFEFF/, "")); } catch { throw invalid(); }
  if (!data || typeof data.name !== "string" || !data.name.trim() || data.name.length > 80 ||
      typeof data.locale !== "string" || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(data.locale) ||
      (data.author != null && (typeof data.author !== "string" || data.author.length > 120)) ||
      !data.translations || typeof data.translations !== "object" || Array.isArray(data.translations) ||
      ![undefined, "en", "ja"].includes(data.fallback)) throw invalid();
  let locale: string;
  try { locale = Intl.getCanonicalLocales(data.locale)[0]; } catch { throw invalid(); }
  if (locale === "ja" || locale === "en") throw new Error(strict ? tr("pack.reserved") : "Reserved locale");
  const translations: Pack["translations"] = {};
  for (const key of keys) {
    const value = data.translations[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)) throw invalid();
    if (!value.trim()) continue;
    if (slots(value) !== slots(ja[key])) {
      if (strict) throw new Error(tr("pack.slot", key));
      continue;
    }
    translations[key] = value;
  }
  if (!Object.keys(translations).length) throw new Error(strict ? tr("pack.noKeys") : "Empty language pack");
  return { locale, name: data.name.trim(), author: data.author, fallback: data.fallback ?? "en", translations };
}
function readPack(locale: string) {
  const raw = read(prefix + locale);
  if (!raw) return;
  try {
    const pack = parsePack(raw, false);
    return pack.locale === locale ? pack : undefined;
  } catch { return; }
}
export function getPreference() {
  const pref = read(prefKey);
  return pref && (pref === "ja" || pref === "en" || readPack(pref)) ? pref : "system";
}
export function setPreference(locale: string) {
  if (!["ja", "en", "system"].includes(locale) && !readPack(locale)) throw new Error(tr("pack.invalid"));
  write(prefKey, locale);
}
export function systemLocale(language: string) {
  const base = language.split("-")[0].toLowerCase();
  return readPack(language)?.locale ?? readPack(base)?.locale ?? (base === "ja" ? "ja" : "en");
}
// Keep the catalog stable for the session, including module-level menu definitions.
const preference = getPreference();
export const activeLocale = preference === "system"
  ? systemLocale(typeof navigator === "undefined" ? "ja" : navigator.language || "en")
  : preference;
const activePack = readPack(activeLocale);
const catalog = activeLocale === "ja" || activePack?.fallback === "ja" ? ja : en;
export function tr(key: Key, ...args: unknown[]): string {
  const label = activePack?.translations[key] ?? catalog[key];
  return args.length ? label.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) : label;
}
export function listPacks() {
  const packs = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const pack = readPack(key.slice(prefix.length));
      if (!pack) continue;
      const { name, locale, author, translations } = pack;
      packs.push({ name, locale, author, count: Object.keys(translations).length });
    }
  } catch { /* Storage unavailable */ }
  return packs.sort((a,b) => a.locale.localeCompare(b.locale));
}
export function registerPack(json: string, replaceLocale?: string) {
  const pack = parsePack(json, true);
  const prev = readPack(pack.locale);
  if (replaceLocale !== undefined && (pack.locale !== replaceLocale || !prev)) throw new Error(tr("pack.mismatch"));
  if (prev && !replaceLocale) throw new Error(tr("pack.exists"));
  // A missing-keys template is a patch, a full pack replaces the old translations.
  if (prev && JSON.parse(json.replace(/^\uFEFF/, "")).partial === true)
    pack.translations = { ...prev.translations, ...pack.translations };
  const normalized = JSON.stringify(pack);
  parsePack(normalized, true);
  write(prefix + pack.locale, normalized);
  return pack.locale;
}
export function removePack(locale: string) {
  if (read(prefKey) === locale) write(prefKey, "system");
  write(prefix + locale, null);
}
export function exportTemplate(missingFor?: string) {
  const pack = missingFor ? readPack(missingFor) : undefined;
  if (missingFor && !pack) throw new Error(tr("pack.invalid"));
  const translations = Object.fromEntries(keys.filter(k => !pack?.translations[k]).map(k => [k, en[k]]));
  return JSON.stringify({
    name: pack?.name ?? "Language name", locale: pack?.locale ?? "xx",
    author: pack?.author ?? "", fallback: pack?.fallback ?? "en",
    partial: !!pack, translations,
  }, null, 2);
}

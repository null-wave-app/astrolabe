// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import en from "./ui.en.json";
import ja from "./ui.ja.json";

const key = "app.workspaceSidebar";
const other = "app.switchingRepositories";
const pack = (translations: Record<string,unknown>, extras = {}) =>
  JSON.stringify({name: "Français", locale: "fr", translations, ...extras});
async function start(language: string) {
  vi.resetModules();
  Object.defineProperty(navigator, "language", { value: language, configurable: true });
  return import("./i18n");
}
afterEach(() => { localStorage.clear(); });

it("keeps translations and placeholders aligned", async () => {
  const api = await start("en-US");
  expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort());
  const template = JSON.parse(api.exportTemplate());
  expect(Object.keys(template.translations)).toHaveLength(api.totalKeys);
  expect(api.registerPack(JSON.stringify(template))).toBe("xx");
  expect(api.listPacks()[0].count).toBe(api.totalKeys);
});

it("uses the OS on first launch and persists explicit choices across sessions", async () => {
  const api = await start("ja-JP");
  expect(api.tr(key)).toBe(ja[key]);
  expect(api.systemLocale("de-DE")).toBe("en");
  api.setPreference("en");
  expect(api.tr(key)).toBe(ja[key]);
  const next = await start("ja-JP");
  expect(next.tr(key)).toBe(en[key]);
  next.setPreference("system");
  expect((await start("ja-JP")).tr(key)).toBe(ja[key]);
});

it("installs, updates from a missing-only template and removes a pack", async () => {
  const api = await start("ja-JP");
  api.registerPack(pack({ [key]: "Zone de travail", unknown: "ignore" }));
  expect(api.systemLocale("fr-FR")).toBe("fr");
  api.setPreference("fr");
  const next = await start("ja");
  expect(next.tr(key)).toBe("Zone de travail");
  expect(next.tr(other)).toBe(en[other]);
  const missing = JSON.parse(next.exportTemplate("fr"));
  expect(missing.translations[key]).toBeUndefined();
  expect(Object.keys(missing.translations)).toHaveLength(api.totalKeys - 1);
  missing.translations = { [other]: "Changement…" };
  next.registerPack(JSON.stringify(missing), "fr");
  expect(next.listPacks()[0].count).toBe(2);
  const updated = await start("en");
  expect(updated.tr(key)).toBe("Zone de travail");
  expect(updated.tr(other)).toBe("Changement…");
  updated.removePack("fr");
  expect(updated.listPacks()).toEqual([]);
  expect(updated.getPreference()).toBe("system");
});

it("rejects invalid or duplicate packs without destroying a working one", async () => {
  const api = await start("en");
  const json = pack({[key]: "X"});
  api.registerPack(json);
  for (const input of ["{", json, pack({[key]:"Y"}, {locale:"ja"}), pack({unknown:"X"}),
    pack({[key]:1}), pack({[key]:"missing {0}"}), pack({[key]:"\u001b"})]) {
    expect(() => api.registerPack(input)).toThrow();
  }
  expect(() => api.registerPack(pack({[key]:"{0}"}), "fr")).toThrow();
  expect(() => api.registerPack(json, "es")).toThrow();
  expect(api.listPacks()[0].count).toBe(1);
});

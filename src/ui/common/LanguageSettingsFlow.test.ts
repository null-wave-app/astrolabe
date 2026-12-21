// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getPreference, listPacks, totalKeys, tr } from "../../lib/i18n";
import { LanguageSettings } from "./LanguageSettings";

it("imports a file, selects it, exports a missing-only patch via Tauri and removes it", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const invoke = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  vi.stubGlobal("confirm", () => true);
  const select = async (id: string) => {
    const element = host.querySelector<HTMLSelectElement>("#" + id)!;
    await act(async () => {
      element.value = "fr";
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!;
  try {
    await act(async () => root.render(createElement(LanguageSettings)));
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const pack = { name: "Français", locale: "fr", translations: { "app.workspaceSidebar": "Espace de travail" } };
    const file = new File([JSON.stringify(pack)], "fr.json", { type: "application/json" });
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(listPacks()[0]).toMatchObject({ locale: "fr", count: 1 });
    await select("language-preference");
    expect(getPreference()).toBe("fr");
    await select("language-template-locale");
    await act(async () => button(tr("language.export")).click());
    await vi.waitFor(() => expect(invoke.mock.calls[0]?.[0]).toBe("write_language_template"));
    const result = JSON.parse(invoke.mock.calls[0][1].contents);
    expect(result.partial).toBe(true);
    expect(Object.keys(result.translations)).toHaveLength(totalKeys - 1);
    await act(async () => button(tr("language.delete")).click());
    expect(getPreference()).toBe("system");
    expect(listPacks()).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});

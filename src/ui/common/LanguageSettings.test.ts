import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import en from "../../lib/langSettings.en.json";
import ja from "../../lib/langSettings.ja.json";
import { LanguageSettings } from "./LanguageSettings";

describe("LanguageSettings", () => {
  it("renders the language preference, pack management, and template controls", () => {
    const html = renderToStaticMarkup(createElement(LanguageSettings));

    expect(html).toContain("language-preference");
    expect(html).toContain("language-template-locale");
    expect(html).toContain(ja["language.title"]);
    expect(html).toContain(ja["language.addFile"]);
    expect(html).toContain(ja["language.export"]);
  });

  it("keeps the Japanese and English settings catalogs flat and bilingual", () => {
    const jaKeys = Object.keys(ja).sort();
    expect(jaKeys).toEqual(Object.keys(en).sort());
    expect(jaKeys.every((key) => key.startsWith("language."))).toBe(true);
    expect(ja["language.title"]).not.toBe(en["language.title"]);
  });
});


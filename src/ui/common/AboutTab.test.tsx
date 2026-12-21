import { describe, expect, it } from "vitest";
import { parseThirdPartyNotices } from "./AboutTab";

describe("parseThirdPartyNotices", () => {
  it("keeps npm, cargo, and other H2 sections as searchable raw text", () => {
    const sections = parseThirdPartyNotices([
      "# Third-party notices",
      "",
      "## npm: react@19.1.0",
      "MIT License",
      "<not-html>",
      "",
      "## cargo: serde@1.0.0",
      "Apache-2.0",
      "",
      "## Generated note",
      "A custom notice",
    ].join("\n"));

    expect(sections).toHaveLength(3);
    expect(sections[0]).toMatchObject({ heading: "npm: react@19.1.0", packageName: "react@19.1.0" });
    expect(sections[0].text).toContain("<not-html>");
    expect(sections[1].packageName).toBe("serde@1.0.0");
    expect(sections[2].packageName).toBe("Generated note");
  });

  it("retains a raw notice that has no H2 headings", () => {
    const [section] = parseThirdPartyNotices("License text");
    expect(["その他の通知", "Other notices"]).toContain(section.packageName);
    expect(section.text).toBe("License text");
  });
});

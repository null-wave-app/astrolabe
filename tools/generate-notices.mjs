import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { cargoNotices } from "./cargo-notices.mjs";
import { npmNotices } from "./npm-notices.mjs";

export function renderNotices(groups) {
  const lines = ["# Astrolabe — Third-party notices",
    "These components retain their own licenses and copyright notices.",
    "For MPL-2.0 components, the Source URL identifies the corresponding unmodified source archive.",
    "Generated with npm run licenses from the locked dependencies for this build target."];
  for (const [kind, packages] of Object.entries(groups)) {
    const sorted = [...packages].sort((a,b) => {
      const x = a.name+"@"+a.version, y = b.name+"@"+b.version;
      return x < y ? -1 : x > y ? 1 : 0;
    });
    for (const {name, version, license, source, text} of sorted) {
      if (!name || !version || !license || !/^https:\/\//.test(source) || !text?.trim())
        throw Error("Incomplete " + kind + " notice for " + name);
      const body = text.replace(/\r\n/g, "\n").trim();
      const fence = "~".repeat(Math.max(3, ...(body.match(/~+/g) ?? []).map(s => s.length + 1)));
      lines.push("## " + kind + ": " + name + "@" + version,
        "License: " + license + "\n\nSource: " + source, fence + "\n" + body + "\n" + fence);
    }
  }
  return lines.join("\n\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const out = join(root,"THIRD_PARTY_NOTICES.md");
  const npm = await npmNotices(root);
  const cargo = cargoNotices(root);
  const content = renderNotices({npm, cargo});
  if (!existsSync(out) || readFileSync(out,"utf8") !== content) writeFileSync(out,content);
  console.log("Third-party notices: " + npm.length + " npm, " + cargo.length + " Cargo.");
}

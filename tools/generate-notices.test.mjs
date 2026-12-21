import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { cargoNotices, cargoText } from "./cargo-notices.mjs";
import { npmNotices } from "./npm-notices.mjs";
import { renderNotices } from "./generate-notices.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("licenses are reproducible and include bundled packages and versioned sources", async () => {
  const cargo = cargoNotices(root);
  const npm = await npmNotices(root);
  const output = renderNotices({npm, cargo});
  assert.equal(output, renderNotices({npm: [...npm].reverse(), cargo: [...cargo].reverse()}));
  assert.equal(output, readFileSync(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8"));
  for (const group of [npm, cargo]) {
    assert.equal(group.length, new Set(group.map(p => p.name+"@"+p.version)).size);
    for (const p of group) assert.ok(p.text.length > 150, p.name);
  }
  for (const name of ["daisyui", "tailwindcss", "monaco-editor", "react", "@visant/psd-engine", "dompurify", "pako"])
    assert.ok(npm.some(p=>p.name===name),name);
  assert.match(npm.find(p=>p.name==="monaco-editor").text,/THIRD-PARTY SOFTWARE NOTICES/);
  assert.match(cargo.find(p=>p.name==="ovba").text,/Tim Weis/);
  for(const p of cargo.filter(p=>p.license.includes("MPL-2.0")))
    assert.equal(p.source, "https://crates.io/api/v1/crates/"+p.name+"/"+p.version+"/download");
  assert.doesNotMatch(output, /[a-z]:[\\/]Users[\\/]|file:\/\/\/|[\\/]node_modules[\\/].*LICENSE\r?$/im);
});

test("unknown or incomplete notices block generation", () => {
  assert.throws(()=>cargoText(root,{manifest_path:root+"tools/test",name:"unreviewed",version:"2"}),/No verified/);
  assert.throws(()=>renderNotices({npm:[{name:"missing"}]}),/Incomplete/);
});

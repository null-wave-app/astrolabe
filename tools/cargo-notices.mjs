import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

const read = file => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();

// These crates omit the workspace license file from their crates.io tarballs.
// Version AND upstream revision must match before a local text can be used.
const missing = new Map();
function supply(ids, repo, revision, filename, local) {
  for (const id of ids) missing.set(id, {repo, revision, filename, local});
}
supply(["alloc-stdlib@0.2.4"], "dropbox/rust-alloc-no-stdlib",
  "ae42d22078b98549e987d2f03d12df7b984fde47", "LICENSE", "alloc-stdlib-BSD.txt");
supply(["webview2-com@0.38.2", "webview2-com-sys@0.38.2"], "wravery/webview2-rs",
  "b74dc5e2b394044bea5191052868ce7a106c202c", "LICENSE", "webview2-com-MIT.txt");
supply(["unic-char-property@0.9.0","unic-char-range@0.9.0","unic-common@0.9.0","unic-ucd-version@0.9.0"],
  "open-i18n/rust-unic", "5878605364af97a3358368a6eaef02104af2e016", "LICENSE-MIT", "rust-unic-MIT.txt");
supply(["unic-ucd-ident@0.9.0"], "open-i18n/rust-unic",
  "8a6ce83063d90b91ae2ce59eddb803edd393fca9", "LICENSE-MIT", "rust-unic-MIT.txt");

export function cargoText(root, pkg) {
  const dir = dirname(pkg.manifest_path);
  const id = pkg.name + "@" + pkg.version;
  const entries = readdirSync(dir, {withFileTypes:true})
    .filter(f => f.isFile() && /^(licen[cs]e|copying|notice|copyright|unlicense)([._-]|$)/i.test(f.name))
    .map(f => f.name).sort();
  const parts = [];
  const lib = join(dir, "src/lib.rs");
  if (existsSync(lib)) {
    const copyright = read(lib).split("\n").slice(0,12)
      .filter(line => /^\/\/[!/]?\s*copyright /i.test(line)).map(line => line.replace(/^\/\/[!/]?\s*/, ""));
    if (copyright.length) parts.push(copyright.join("\n"));
  }
  for (const file of entries) parts.push(file + "\n\n" + read(join(dir,file)));
  if (!entries.some(file => !/^(copyright|notice)|\.spdx$/i.test(file))) {
    const src = missing.get(id);
    if (!src || JSON.parse(read(join(dir, ".cargo_vcs_info.json"))).git.sha1 !== src.revision)
      throw Error("No verified license text for " + id);
    parts.push("https://github.com/" + src.repo + "/blob/" + src.revision + "/" + src.filename,
      read(join(root, "tools/license-texts", src.local)));
  }
  // The Windows crate also links Microsoft's native WebView2 loader.
  // The x86, x64 and ARM64 .lib files were compared with the SDK archive.
  if (pkg.name === "webview2-com-sys") {
    if (pkg.version !== "0.38.2") throw Error("Review the WebView2 SDK license for " + id);
    parts.push("Microsoft WebView2 SDK 1.0.3650.58 (WebView2LoaderStatic.lib)",
      "https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3650.58",
      read(join(root, "tools/license-texts/WebView2-LICENSE.txt")),
      read(join(root, "tools/license-texts/WebView2-NOTICE.txt")));
  }
  return parts.join("\n\n");
}

export function cargoNotices(root) {
  const run = (...args) => execFileSync("cargo", args, {
    cwd: join(root, "src-tauri"), encoding:"utf8", maxBuffer: 64 * 1024 * 1024,
    windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  });
  const target = process.env.TAURI_ENV_TARGET_TRIPLE || process.env.CARGO_BUILD_TARGET ||
    run("-vV").match(/^host: (\S+)/m)[1];
  // Resolve locked dependencies for the distribution target. Exclude tests,
  // build scripts and procedural macros, which do not run in the application.
  const meta = JSON.parse(run("metadata","--locked","--format-version","1","--filter-platform",target));
  const tree = run("tree","--locked","--offline","--target",target,"-e","normal,no-proc-macro",
    "--prefix","none","--format","{p}");
  const ids = new Set(tree.trim().split(/\r?\n/).map(line => line.split(" ").slice(0,2).join(" ")));
  const results = [];
  for (const pkg of meta.packages) {
    const {name, version} = pkg;
    if (!ids.delete(name + " v" + version) || pkg.id === meta.resolve.root) continue;
    if (pkg.source !== "registry+https://github.com/rust-lang/crates.io-index")
      throw Error("Review the source URL for " + name);
    const license = pkg.license || (name === "ovba" && version === "0.7.1" ? "MIT" : null);
    if (!license) throw Error("Missing license identifier for " + name);
    results.push({name, version, license, source:"https://crates.io/api/v1/crates/"+name+"/"+version+"/download",
      text:cargoText(root, pkg)});
  }
  if (ids.size || !results.length) throw Error("Incomplete Cargo inventory: " + [...ids].join(", "));
  return results;
}

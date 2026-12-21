// Keep local build paths out of Rust panic locations in distributed executables.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env };
const sep = "\x1f";
const flags = env.CARGO_ENCODED_RUSTFLAGS?.split(sep) ??
  (env.RUSTFLAGS ?? "").split(" ").filter(Boolean);
const paths = new Map();
function remap(dir, label) {
  if (!dir) return;
  const path = resolve(dir);
  paths.set(path, label);
  try { paths.set(realpathSync(path), label); } catch { /* Cargo may create it later. */ }
}
remap(homedir(), "/build/home");
remap(env.CARGO_HOME, "/build/cargo");
remap(env.RUSTUP_HOME, "/build/rustup");
remap(root, "/build/astrolabe");
for (const [path,label] of [...paths].sort(([a],[b]) => a.length-b.length)) {
  for (const prefix of new Set([path, path.replaceAll("\\", "/")])) {
    flags.push("--remap-path-prefix=" + prefix + "=" + label);
  }
}
env.CARGO_ENCODED_RUSTFLAGS = flags.join(sep);
const cli = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
execFileSync(process.execPath, [cli, "build", "--no-bundle"], { cwd: root, env, stdio: "inherit" });

const target = resolve(root, "src-tauri", env.CARGO_TARGET_DIR || "target");
const exe = join(target, env.CARGO_BUILD_TARGET || "", "release", process.platform === "win32" ? "astrolabe.exe" : "astrolabe");
const bytes = readFileSync(exe);
for (const path of paths.keys()) {
  for (const prefix of new Set([path, path.replaceAll("\\", "/")])) {
    if (bytes.includes(prefix) || bytes.includes(Buffer.from(prefix, "utf16le"))) {
      throw Error("Local path found in release executable. Do not distribute this build.");
    }
  }
}
console.log("Release executable passed the local build path check.");

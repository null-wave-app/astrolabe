import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("release version changes only app fields and validates all manifests first",
  { skip: process.platform !== "win32" }, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "astrolabe-version-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "src-tauri"));
    const files = ["package.json", "package-lock.json", "src-tauri/tauri.conf.json",
      "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];
    for (const name of [...files, "set-version.ps1"]) {
      copyFileSync(new URL("../" + name, import.meta.url), join(dir, name));
    }
    const snapshot = () => files.map(name => readFileSync(join(dir, name), "utf8"));
    const run = version => spawnSync("powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "set-version.ps1", version],
      { cwd: dir, encoding: "utf8" });
    const original = snapshot();
    const old = JSON.parse(original[0]).version;
    const next = "999.998.997";
    const update = run(next);
    assert.equal(update.status, 0, update.stderr);
    snapshot().forEach((content, i) => {
      assert.equal(content.split(next).length - 1, i === 1 ? 2 : 1);
      assert.equal(content.replaceAll(next, old), original[i]);
    });
    assert.equal(run(old).status, 0);
    assert.deepEqual(snapshot(), original);
    assert.equal(run("invalid").status, 1);
    writeFileSync(join(dir, "src-tauri/Cargo.lock"), "missing app entry");
    const broken = snapshot();
    assert.equal(run(next).status, 1);
    assert.deepEqual(snapshot(), broken);
  });

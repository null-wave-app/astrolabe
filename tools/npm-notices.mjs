import fs from "node:fs";
import path from "node:path";

const CSS_BUILD_PACKAGES = new Set(["daisyui", "tailwindcss", "@tailwindcss/vite"]);
const UPSTREAM_LICENSE_TEXTS = new Map([
  ["@visant/psd-engine@0.2.5", "tools/license-texts/visant-MIT.txt"],
]);

/**
 * Return notices for the application dependencies and CSS build dependencies.
 * The lockfile is the source of truth for dependency resolution.
 *
 * @param {string} root repository root containing package.json and package-lock.json
 * @returns {Array<{name: string, version: string, license: string, source: string, text: string}>}
 */
export function npmNotices(root) {
  const rootDir = path.resolve(root);
  const packageJson = readJson(path.join(rootDir, "package.json"), "package.json");
  const lock = readJson(path.join(rootDir, "package-lock.json"), "package-lock.json");
  const packages = lock.packages;
  if (!packages || typeof packages !== "object") {
    throw new Error("package-lock.json does not contain a packages map");
  }

  const roots = new Set(Object.keys(packageJson.dependencies ?? {}));
  for (const name of CSS_BUILD_PACKAGES) {
    if (packageJson.devDependencies?.[name]) roots.add(name);
  }

  const selected = new Map();
  const queue = [...roots].sort().map((name) => ({ parentKey: "", name }));
  while (queue.length) {
    const request = queue.shift();
    const resolved = resolveDependency(packages, request.parentKey, request.name);
    if (!resolved) throw new Error(`Cannot resolve npm dependency ${request.name} from package-lock.json`);
    if (selected.has(resolved.key)) continue;
    selected.set(resolved.key, resolved);
    for (const dependencyName of Object.keys(resolved.info.dependencies ?? {}).sort()) {
      const dependency = resolveDependency(packages, resolved.key, dependencyName);
      if (!dependency) {
        throw new Error(`Cannot resolve npm dependency ${dependencyName} of ${resolved.name}`);
      }
      if (!dependency.info.optional) queue.push({ parentKey: resolved.key, name: dependencyName });
    }
  }

  const notices = [...selected.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || String(a.info.version).localeCompare(String(b.info.version)) || a.key.localeCompare(b.key))
    .map(({ name, key, info }) => noticeForPackage(rootDir, name, key, info));
  const unique = new Map();
  for (const notice of notices) unique.set(`${notice.name}@${notice.version}`, notice);
  return [...unique.values()];
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    const detail = error && typeof error === "object" && "code" in error ? String(error.code) : "invalid JSON";
    throw new Error(`Unable to read ${label}: ${detail}`);
  }
}

function resolveDependency(packages, parentKey, name) {
  let directory = parentKey;
  while (true) {
    const candidate = path.posix.join(directory, "node_modules", name);
    const info = packages[candidate];
    if (info) return { key: candidate, name, info };
    if (!directory) break;
    const next = path.posix.dirname(directory);
    if (next === directory) break;
    directory = next === "." ? "" : next;
  }
  return undefined;
}

function noticeForPackage(rootDir, name, key, lockInfo) {
  const packageDirectory = path.join(rootDir, key.replaceAll("/", path.sep));
  const packageJson = readJson(path.join(packageDirectory, "package.json"), `${name}/package.json`);
  const version = String(lockInfo.version ?? packageJson.version ?? "");
  if (packageJson.name !== name || packageJson.version !== version) {
    throw new Error("Installed package differs from the lockfile: " + name + ". Run npm ci.");
  }
  if (!version) throw new Error(`Missing version for npm package ${name}`);
  const license = lockInfo.license ?? packageJson.license;
  if (typeof license !== "string" || !license.trim()) {
    throw new Error(`Missing license declaration for npm package ${name}@${version}`);
  }
  const licenseFiles = findLicenseFiles(packageDirectory);
  let hasLicenseText = licenseFiles.some((file) => isPrimaryLicenseFile(path.basename(file)));
  if (!licenseFiles.length) {
    const upstreamFile = UPSTREAM_LICENSE_TEXTS.get(`${name}@${version}`);
    if (upstreamFile) {
      const candidate = path.join(rootDir, upstreamFile);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        licenseFiles.push(candidate);
        hasLicenseText = true;
      }
    }
  }
  if (!licenseFiles.length) throw new Error(`Missing license text for npm package ${name}@${version}`);
  if (!hasLicenseText) throw new Error(`Missing license text for npm package ${name}@${version}`);
  const text = licenseFiles.map((file) => fs.readFileSync(file, "utf8").trimEnd()).filter(Boolean).join("\n\n");
  if (!text) throw new Error(`Empty license text for npm package ${name}@${version}`);
  return { name, version, license, source: publicSource(packageJson, lockInfo, name, version), text };
}

function findLicenseFiles(packageDirectory) {
  const found = [];
  const visit = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      const detail = error && typeof error === "object" && "code" in error ? String(error.code) : "unreadable directory";
      throw new Error(`Unable to inspect npm package license files: ${detail}`);
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === "node_modules") continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && isLicenseFile(entry.name)) found.push(fullPath);
    }
  };
  visit(packageDirectory);
  return found.sort((a, b) => a.localeCompare(b));
}

function isLicenseFile(name) {
  return /^(?:licen[cs]e|copying|notice|notices|third[ ._-]?party[ ._-]?notices?)(?:[._-].*)?$/i.test(name);
}

function isPrimaryLicenseFile(name) {
  return /^(?:licen[cs]e|copying)(?:[._-].*)?$/i.test(name);
}

function publicSource(packageJson, lockInfo, name, version) {
  const candidates = [];
  const repository = packageJson.repository;
  if (typeof repository === "string") candidates.push(repository);
  else if (repository && typeof repository.url === "string") candidates.push(repository.url);
  if (typeof packageJson.homepage === "string") candidates.push(packageJson.homepage);
  if (typeof lockInfo.resolved === "string") candidates.push(lockInfo.resolved);
  candidates.push(`https://www.npmjs.com/package/${encodeURIComponent(name)}/v/${encodeURIComponent(version)}`);
  for (const candidate of candidates) {
    const normalized = normalizePublicUrl(candidate);
    if (normalized) return normalized;
  }
  throw new Error(`No public source URL for npm package ${name}@${version}`);
}

function normalizePublicUrl(value) {
  let candidate = value.trim();
  if (candidate.startsWith("git+")) candidate = candidate.slice(4);
  if (candidate.startsWith("git://")) candidate = `https://${candidate.slice("git://".length)}`;
  if (/^github:[^/]+\/[^/]+$/i.test(candidate)) candidate = `https://github.com/${candidate.slice(7)}`;
  if (candidate.endsWith(".git")) candidate = candidate.slice(0, -4);
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:") return undefined;
    return url.toString().replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

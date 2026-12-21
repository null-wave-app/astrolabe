import { addHostMapping, buildWebUrl, lookupHostMapping, parseRemoteHost } from "./hostMapping";

/** Preserve HTTP(S) ports but never forward credentials, queries or an SSH port. */
function webTarget(remote: string | null | undefined) {
  const parsed = parseRemoteHost(remote);
  if (!parsed || !remote) return null;
  const base = /^https?:\/\//i.test(remote.trim())
    ? new URL(remote.trim()).origin
    : `https://${parsed.host}`;
  return { ...parsed, base };
}

export function webUrlFromRemote(remote: string | null | undefined): string | null {
  const target = webTarget(remote);
  return target && buildWebUrl(target.base, target.repoPath);
}

/** A single probe for clone and browser actions. Never retry HTTPS over HTTP. */
export async function resolveWebTarget(
  remote: string | undefined,
  probe: (url: string) => Promise<boolean>,
) {
  const target = webTarget(remote);
  if (!target) return null;
  const { host, repoPath, base } = target;
  const mapping = lookupHostMapping(host);
  if (mapping && isWebBase(mapping.webBaseUrl)) {
    const mapped = new URL(mapping.webBaseUrl);
    // Old versions cached HTTP fallbacks by hostname, regardless of remote scheme.
    const sameOrigin = mapped.origin === base;
    const customHttps = mapped.protocol === "https:" &&
      (mapped.hostname !== host || mapped.pathname !== "/" || mapped.port !== "");
    if (sameOrigin || mapping.explicitHttp || customHttps) {
      const url = buildWebUrl(mapping.webBaseUrl, repoPath);
      return { host, repoPath, guess: mapping.webBaseUrl, url };
    }
  }
  const url = buildWebUrl(base, repoPath);
  const reachable = await probe(url).catch(() => false);
  if (reachable && !new URL(base).port && !lookupHostMapping(host)) {
    addHostMapping({ host, webBaseUrl: base }, true);
  }
  return { host, repoPath, guess: base, url: reachable ? url : null };
}

export function isWebBase(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:\/\//i.test(value) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

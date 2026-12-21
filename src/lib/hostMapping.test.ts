import { resolveWebTarget } from "./remoteUrl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addHostMapping,
  buildWebUrl,
  getHostMappings,
  lookupHostMapping,
  parseRemoteHost,
  removeHostMapping,
  setHostMappings,
} from "./hostMapping";

describe("parseRemoteHost", () => {
  it("parses scp-form git@host:group/repo.git", () => {
    expect(parseRemoteHost("git@git.example.com:group/repo.git")).toEqual({
      host: "git.example.com",
      repoPath: "group/repo",
    });
  });

  it("keeps subgroups in scp form and strips .git", () => {
    expect(parseRemoteHost("git@host:group/sub/repo.git")).toEqual({
      host: "host",
      repoPath: "group/sub/repo",
    });
  });

  it("handles ssh:// with user and port (drops both)", () => {
    expect(parseRemoteHost("ssh://git@host.example:2222/group/repo.git")).toEqual({
      host: "host.example",
      repoPath: "group/repo",
    });
  });

  it("handles https and drops embedded credentials + .git", () => {
    expect(parseRemoteHost("https://user:token@host/group/repo.git")).toEqual({
      host: "host",
      repoPath: "group/repo",
    });
    expect(parseRemoteHost("https://host/group/repo")).toEqual({
      host: "host",
      repoPath: "group/repo",
    });
  });

  it("returns null for empty / unparseable / pathless input", () => {
    expect(parseRemoteHost("")).toBeNull();
    expect(parseRemoteHost(null)).toBeNull();
    expect(parseRemoteHost(undefined)).toBeNull();
    expect(parseRemoteHost("not a url")).toBeNull();
    expect(parseRemoteHost("https://host/")).toBeNull();
  });
});

describe("buildWebUrl", () => {
  it("joins base + path, absorbing slashes and .git", () => {
    expect(buildWebUrl("https://host", "group/repo")).toBe("https://host/group/repo");
    expect(buildWebUrl("https://host/", "/group/repo/")).toBe("https://host/group/repo");
    expect(buildWebUrl("http://host:8080", "group/sub/repo.git")).toBe(
      "http://host:8080/group/sub/repo",
    );
  });

  it("keeps a custom base path segment (e.g. reverse-proxied git)", () => {
    expect(buildWebUrl("https://intranet/git", "group/repo")).toBe(
      "https://intranet/git/group/repo",
    );
  });
});

/** Map ベースの最小 localStorage スタブ（vitest の node 環境には localStorage が無い）。 */
function makeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
  };
}

describe("host mapping storage", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not downgrade a secure remote using old HTTP auto-detection", async () => {
    const probe = vi.fn(async () => false);
    setHostMappings([{ host: "host", webBaseUrl: "http://host" }]);
    expect((await resolveWebTarget("git@host:org/repo", probe))?.url).toBeNull();
    expect(probe.mock.calls).toEqual([["https://host/org/repo"]]);
    expect((await resolveWebTarget("http://host/org/repo", probe))?.url).toBe("http://host/org/repo");
    addHostMapping({ host: "host", webBaseUrl: "http://host:8080" });
    expect((await resolveWebTarget("git@host:org/repo", probe))?.url).toBe("http://host:8080/org/repo");
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("adds, looks up, and removes mappings by host", () => {
    addHostMapping({ host: "git.example.com", webBaseUrl: "https://git.example.com" });
    expect(lookupHostMapping("git.example.com")).toEqual({
      host: "git.example.com",
      webBaseUrl: "https://git.example.com",
    });
    expect(lookupHostMapping("unknown")).toBeNull();

    removeHostMapping("git.example.com");
    expect(lookupHostMapping("git.example.com")).toBeNull();
    expect(getHostMappings()).toEqual([]);
  });

  it("dedupes by host (updates webBaseUrl) and trims trailing slash", () => {
    addHostMapping({ host: "host", webBaseUrl: "http://host/" });
    addHostMapping({ host: "host", webBaseUrl: "https://host" });
    expect(getHostMappings()).toEqual([{ host: "host", webBaseUrl: "https://host" }]);
  });

  it("ignores blank host/base and survives corrupt storage", () => {
    addHostMapping({ host: "  ", webBaseUrl: "https://host" });
    addHostMapping({ host: "host", webBaseUrl: "   " });
    expect(getHostMappings()).toEqual([]);

    localStorage.setItem("gitgui.hostMappings", "{ not json");
    expect(getHostMappings()).toEqual([]);

    setHostMappings([{ host: "h", webBaseUrl: "https://h" }]);
    expect(getHostMappings()).toEqual([{ host: "h", webBaseUrl: "https://h" }]);
  });
});

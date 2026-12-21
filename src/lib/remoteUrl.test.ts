import { describe, expect, it, vi } from "vitest";

import { isWebBase, resolveWebTarget, webUrlFromRemote } from "./remoteUrl";

describe("webUrlFromRemote", () => {
  it("converts scp-form git@github.com:org/repo.git", () => {
    expect(webUrlFromRemote("git@github.com:org/repo.git")).toBe("https://github.com/org/repo");
  });

  it("keeps GitLab subgroups in scp form", () => {
    expect(webUrlFromRemote("git@gitlab.com:group/sub/repo.git")).toBe(
      "https://gitlab.com/group/sub/repo",
    );
  });

  it("strips .git from https URLs", () => {
    expect(webUrlFromRemote("https://github.com/org/repo.git")).toBe("https://github.com/org/repo");
    expect(webUrlFromRemote("https://gitlab.example.com/org/repo")).toBe(
      "https://gitlab.example.com/org/repo",
    );
  });

  it("handles ssh:// with user and port (drops both)", () => {
    expect(webUrlFromRemote("ssh://git@host.example:2222/org/repo.git")).toBe(
      "https://host.example/org/repo",
    );
  });

  it("handles git:// scheme", () => {
    expect(webUrlFromRemote("git://host/org/repo.git")).toBe("https://host/org/repo");
  });

  it("drops embedded credentials from https URLs", () => {
    expect(webUrlFromRemote("https://user:token@github.com/org/repo.git")).toBe(
      "https://github.com/org/repo",
    );
  });

  it("returns null for empty / unparseable / pathless input", () => {
    expect(webUrlFromRemote("")).toBeNull();
    expect(webUrlFromRemote(null)).toBeNull();
    expect(webUrlFromRemote(undefined)).toBeNull();
    expect(webUrlFromRemote("not a url")).toBeNull();
    expect(webUrlFromRemote("https://github.com/")).toBeNull();
  });
});

describe("remote web probes", () => {
  it.each([
    ["https://host:8443/team/repo.git", "https://host:8443/team/repo"],
    ["http://host:8080/team/repo.git", "http://host:8080/team/repo"],
    ["ssh://git@host:2222/team/repo.git", "https://host/team/repo"],
    ["git@host:team/repo.git", "https://host/team/repo"],
    ["https://user:token@github.com/org/repo.git?x=1#foo", "https://github.com/org/repo"],
  ])("only tries the expected URL for %s", async (remote, expected) => {
    const probe = vi.fn(async () => false);
    expect((await resolveWebTarget(remote, probe))?.url).toBeNull();
    expect(probe.mock.calls).toEqual([[expected]]);
  });

  it("does not probe local paths or invalid schemes", async () => {
    const probe = vi.fn(async () => true);
    for (const path of ["C:/repo", "D:\\repo", "file:///tmp/repo", "file://host/repo"]) {
      expect(await resolveWebTarget(path, probe)).toBeNull();
    }
    expect(probe).not.toHaveBeenCalled();
    expect(isWebBase("file://host/repo")).toBe(false);
    expect(isWebBase("https://user:token@github.com/org/repo.git")).toBe(false);
  });
});

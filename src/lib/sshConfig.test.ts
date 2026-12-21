import { describe, expect, it } from "vitest";

import type { SshKey } from "../domain/types";
import {
  appendHostBlock,
  buildHostBlock,
  identityFileCandidates,
  isHostKnownHostRegistered,
  normalizeIdentityFilePath,
  parseSshConfig,
  sshPrivateKeyPath,
  sshConfigHostCandidates,
} from "./sshConfig";

function makeKey(overrides: Partial<SshKey>): SshKey {
  return {
    name: "id_ed25519",
    path: "/fixture-home/me/.ssh/id_ed25519.pub",
    publicKey: "ssh-ed25519 AAAA... comment",
    hasPrivate: true,
    ...overrides,
  };
}

describe("parseSshConfig", () => {
  it("parses a single Host block with params", () => {
    const content = [
      "Host github.com",
      "    HostName github.com",
      "    User git",
      "    IdentityFile ~/.ssh/id_ed25519",
    ].join("\n");

    expect(parseSshConfig(content)).toEqual([
      {
        host: "github.com",
        params: {
          HostName: "github.com",
          User: "git",
          IdentityFile: "~/.ssh/id_ed25519",
        },
      },
    ]);
  });

  it("parses multiple Host blocks", () => {
    const content = [
      "Host github.com",
      "    HostName github.com",
      "",
      "Host work",
      "    HostName gitlab.example.com",
      "    Port 2222",
    ].join("\n");

    const hosts = parseSshConfig(content);
    expect(hosts).toHaveLength(2);
    expect(hosts[0]).toEqual({ host: "github.com", params: { HostName: "github.com" } });
    expect(hosts[1]).toEqual({
      host: "work",
      params: { HostName: "gitlab.example.com", Port: "2222" },
    });
  });

  it("ignores comments and blank lines", () => {
    const content = [
      "# a comment",
      "",
      "Host github.com",
      "  # nested comment",
      "    HostName github.com",
      "",
    ].join("\n");

    expect(parseSshConfig(content)).toEqual([
      { host: "github.com", params: { HostName: "github.com" } },
    ]);
  });

  it("ignores lines before the first Host", () => {
    const content = ["ServerAliveInterval 60", "Host github.com", "    User git"].join("\n");

    expect(parseSshConfig(content)).toEqual([{ host: "github.com", params: { User: "git" } }]);
  });

  it("strips surrounding quotes from values", () => {
    const content = ['Host example', '    IdentityFile "C:\\fixture-user\\.ssh\\id_rsa"'].join("\n");

    expect(parseSshConfig(content)).toEqual([
      { host: "example", params: { IdentityFile: "C:\\fixture-user\\.ssh\\id_rsa" } },
    ]);
  });

  it("returns an empty array for empty content", () => {
    expect(parseSshConfig("")).toEqual([]);
  });

  it("handles CRLF line endings", () => {
    const content = "Host foo\r\n    HostName foo.example.com\r\n";
    expect(parseSshConfig(content)).toEqual([
      { host: "foo", params: { HostName: "foo.example.com" } },
    ]);
  });
});

describe("buildHostBlock", () => {
  it("includes only the provided optional fields", () => {
    expect(buildHostBlock({ host: "myserver", hostName: "example.com" })).toBe(
      "Host myserver\n    HostName example.com",
    );
  });

  it("includes all fields when provided", () => {
    expect(
      buildHostBlock({
        host: "myserver",
        hostName: "example.com",
        user: "deploy",
        port: "2222",
        identityFile: "~/.ssh/id_ed25519",
      }),
    ).toBe(
      [
        "Host myserver",
        "    HostName example.com",
        "    User deploy",
        "    Port 2222",
        "    IdentityFile ~/.ssh/id_ed25519",
      ].join("\n"),
    );
  });

  it("normalizes Windows tilde paths so OpenSSH can expand them", () => {
    expect(normalizeIdentityFilePath("~\\.ssh\\id_rsa")).toBe("~/.ssh/id_rsa");
    expect(buildHostBlock({ host: "legacy", identityFile: "~\\.ssh\\id_rsa" })).toContain(
      "IdentityFile ~/.ssh/id_rsa",
    );
    expect(buildHostBlock({ host: "legacy", allowLegacyRsa: true })).toContain(
      "PubkeyAcceptedKeyTypes +ssh-rsa",
    );
  });
});

describe("appendHostBlock", () => {
  it("appends with a blank-line separator to non-empty content", () => {
    const content = "Host existing\n    HostName existing.example.com\n";
    const block = "Host newhost\n    HostName new.example.com";

    expect(appendHostBlock(content, block)).toBe(
      "Host existing\n    HostName existing.example.com\n\nHost newhost\n    HostName new.example.com\n",
    );
  });

  it("returns just the block (with trailing newline) when content is empty", () => {
    const block = "Host newhost\n    HostName new.example.com";
    expect(appendHostBlock("", block)).toBe(`${block}\n`);
  });

  it("trims trailing whitespace from existing content before appending", () => {
    const content = "Host existing\n    HostName existing.example.com\n\n\n   \n";
    const block = "Host newhost\n    HostName new.example.com";

    expect(appendHostBlock(content, block)).toBe(
      "Host existing\n    HostName existing.example.com\n\nHost newhost\n    HostName new.example.com\n",
    );
  });
});

describe("identityFileCandidates", () => {
  it("suggests the private key path (strips .pub) for keys with a private half", () => {
    const keys = [
      makeKey({ path: "/fixture-home/me/.ssh/id_ed25519.pub", hasPrivate: true }),
      makeKey({ name: "id_rsa", path: "/fixture-home/me/.ssh/id_rsa.pub", hasPrivate: false }),
    ];
    expect(identityFileCandidates(keys)).toEqual(["/fixture-home/me/.ssh/id_ed25519"]);
  });

  it("dedupes identical candidate paths", () => {
    const keys = [
      makeKey({ path: "/fixture-home/me/.ssh/id_ed25519.pub" }),
      makeKey({ path: "/fixture-home/me/.ssh/id_ed25519.pub" }),
    ];
    expect(identityFileCandidates(keys)).toEqual(["/fixture-home/me/.ssh/id_ed25519"]);
  });

  it("returns an empty array when no key has a private half", () => {
    expect(identityFileCandidates([makeKey({ hasPrivate: false })])).toEqual([]);
  });
});

describe("sshPrivateKeyPath", () => {
  it("returns the private full path for a paired public key", () => {
    expect(
      sshPrivateKeyPath(
        makeKey({ path: "C:\\fixture-user\\.ssh\\id_ed25519.pub", hasPrivate: true }),
      ),
    ).toBe("C:\\fixture-user\\.ssh\\id_ed25519");
  });

  it("keeps a private-only key path unchanged", () => {
    expect(sshPrivateKeyPath(makeKey({ path: "/fixture-home/me/.ssh/id_ed25519", hasPrivate: true }))).toBe(
      "/fixture-home/me/.ssh/id_ed25519",
    );
  });

  it("returns null when the private key does not exist", () => {
    expect(sshPrivateKeyPath(makeKey({ hasPrivate: false }))).toBeNull();
  });
});

describe("sshConfigHostCandidates", () => {
  it("collects Host aliases and HostName values", () => {
    const hosts = parseSshConfig(
      ["Host github.com", "    HostName github.com", "", "Host work", "    HostName gitlab.example.com"].join(
        "\n",
      ),
    );
    expect(sshConfigHostCandidates(hosts)).toEqual(["github.com", "work", "gitlab.example.com"]);
  });

  it("splits space-separated multi-pattern Host lines", () => {
    const hosts = parseSshConfig("Host foo bar\n    HostName foo.example.com");
    expect(sshConfigHostCandidates(hosts)).toEqual(["foo", "bar", "foo.example.com"]);
  });

  it("excludes wildcard patterns", () => {
    const hosts = parseSshConfig("Host *\n    User git\n\nHost real\n    HostName real.example.com");
    expect(sshConfigHostCandidates(hosts)).toEqual(["real", "real.example.com"]);
  });

  it("dedupes repeated values", () => {
    const hosts = parseSshConfig("Host github.com\n    HostName github.com");
    expect(sshConfigHostCandidates(hosts)).toEqual(["github.com"]);
  });
});

describe("isHostKnownHostRegistered", () => {
  it("returns true when the Host alias is in known_hosts", () => {
    const [entry] = parseSshConfig("Host github.com\n    HostName github.com");
    expect(isHostKnownHostRegistered(entry, ["github.com"])).toBe(true);
  });

  it("returns true when the HostName is in known_hosts", () => {
    const [entry] = parseSshConfig("Host work\n    HostName gitlab.example.com");
    expect(isHostKnownHostRegistered(entry, ["gitlab.example.com"])).toBe(true);
  });

  it("returns false when neither alias nor HostName is registered", () => {
    const [entry] = parseSshConfig("Host work\n    HostName gitlab.example.com");
    expect(isHostKnownHostRegistered(entry, ["other.example.com"])).toBe(false);
  });

  it("returns false when known_hosts is empty", () => {
    const [entry] = parseSshConfig("Host github.com\n    HostName github.com");
    expect(isHostKnownHostRegistered(entry, [])).toBe(false);
  });
});

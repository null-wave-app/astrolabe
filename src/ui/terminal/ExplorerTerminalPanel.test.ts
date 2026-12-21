// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("./TerminalSurface", () => ({
  TerminalSurface: ({ workspace, shell, active, visible }: {
    workspace: { kind: string; path: string }; shell: string; active: boolean; visible: boolean;
  }) => createElement("div", {
    "data-testid": "surface", "data-repo": workspace.path, "data-kind": workspace.kind, "data-active": active,
    "data-visible": visible, "data-shell": shell,
  }),
}));
vi.mock("./CommandHistoryTab", () => ({ CommandHistoryTab: () => null }));
import { ExplorerTerminalPanel } from "./ExplorerTerminalPanel";
import { terminalSessionWorkspaces } from "./ExplorerTerminalPanel";

it("keeps independent repo terminal tabs mounted across switches and hides all during transition", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const props = { shell: "powershell", open: true, workspaces: [{ kind: "repo" as const, path: "A" }, { kind: "repo" as const, path: "B" }] };
  try {
    await act(async () => root.render(createElement(ExplorerTerminalPanel, { ...props, workspace: { kind: "repo", path: "A" } })));
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="新しいターミナルのシェル"]')!;
    await act(async () => {
      chooser.value = chooser.options[1].value;
      chooser.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelectorAll('[data-repo="A"]')).toHaveLength(2);
    await act(async () => root.render(createElement(ExplorerTerminalPanel, { ...props, workspace: { kind: "repo", path: "B" } })));
    expect(host.querySelectorAll('[data-repo="A"]')).toHaveLength(2);
    expect(host.querySelectorAll('[data-repo="B"]')).toHaveLength(1);
    expect(host.querySelector('[data-repo="A"][data-visible="true"]')).toBeNull();
    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      ...props, workspace: { kind: "repo", path: "B" }, workspaceTransition: { kind: "repo", path: "B" },
    })));
    expect(host.querySelector('[data-visible="true"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("chooses a shell for a new tab without changing the existing session", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      workspace: { kind: "repo", path: "A" }, shell: "powershell", open: true,
    })));
    const firstSurface = host.querySelector('[data-testid="surface"]')!;
    expect(firstSurface.getAttribute("data-shell")).toBe("powershell");

    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="新しいターミナルのシェル"]')!;
    const nextShell = chooser.options[1].value;
    await act(async () => {
      chooser.value = nextShell;
      chooser.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelectorAll('[data-testid="surface"]')).toHaveLength(2);
    expect(host.querySelector('[data-testid="surface"]')?.getAttribute("data-shell")).toBe("powershell");
    expect(host.querySelectorAll(`[data-shell="${nextShell}"]`)).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("binds an unopened repo to the current default shell while keeping the live session", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      workspace: { kind: "repo", path: "A" }, workspaces: [{ kind: "repo", path: "B" }], shell: "powershell", open: false,
    })));
    expect(host.querySelectorAll('[data-testid="surface"]')).toHaveLength(0);
    expect(host.querySelector('[data-repo="B"]')).toBeNull();

    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      workspace: { kind: "repo", path: "A" }, workspaces: [{ kind: "repo", path: "B" }], shell: "cmd", open: false,
    })));
    expect(host.querySelectorAll('[data-testid="surface"]')).toHaveLength(0);

    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      workspace: { kind: "repo", path: "A" }, workspaces: [{ kind: "repo", path: "B" }], shell: "cmd", open: true,
    })));
    expect(host.querySelector('[data-repo="A"]')?.getAttribute("data-shell")).toBe("cmd");

    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      workspace: { kind: "repo", path: "B" }, workspaces: [{ kind: "repo", path: "A" }], shell: "sh", open: true,
    })));
    expect(host.querySelector('[data-repo="A"]')?.getAttribute("data-shell")).toBe("cmd");
    expect(host.querySelector('[data-repo="B"]')?.getAttribute("data-shell")).toBe("sh");
  } finally {
    await act(async () => root.unmount());
  }
});

it("propagates folder cwd and keeps same-path repo/folder sessions distinct", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const samePath = "C:\\work\\shared";
  try {
    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      workspace: { kind: "folder", path: samePath },
      workspaces: [
        { kind: "repo", path: samePath },
        { kind: "folder", path: samePath },
      ],
      shell: "powershell", open: true,
    })));
    const surfaces = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="surface"]'));
    expect(surfaces).toHaveLength(1);
    expect(surfaces.filter((surface) => surface.dataset.repo === samePath)).toHaveLength(1);
    expect(terminalSessionWorkspaces({ kind: "folder", path: samePath }, [
      { kind: "repo", path: samePath },
      { kind: "folder", path: samePath },
    ])).toHaveLength(2);
    expect(host.querySelectorAll('[data-kind="repo"]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-kind="folder"]')).toHaveLength(1);
    expect(host.querySelector('[data-kind="folder"]')?.getAttribute("data-visible")).toBe("true");
    expect(Array.from(host.querySelectorAll("button")).some((button) => button.textContent === "実行ログ")).toBe(false);

    await act(async () => root.render(createElement(ExplorerTerminalPanel, {
      workspace: { kind: "repo", path: samePath },
      workspaces: [
        { kind: "repo", path: samePath },
        { kind: "folder", path: samePath },
      ],
      shell: "powershell", open: true,
    })));
    expect(host.querySelector('[data-kind="repo"]')?.getAttribute("data-visible")).toBe("true");
    expect(host.querySelector('[data-kind="folder"]')?.getAttribute("data-visible")).toBe("false");
    expect(host.querySelector('button[role="tab"]')?.textContent).toBe("ターミナル 1");
    expect(host.querySelector('button[role="tab"][aria-selected="true"]')?.textContent).toBe("ターミナル 1");
    expect(host.querySelector('button[role="tab"]:last-of-type')).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
  }
});


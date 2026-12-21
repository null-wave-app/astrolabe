// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(),
  terminals: [] as Array<{
    options: { fontSize: number };
    disposed: boolean;
    blurred: number;
    focused: number;
    input: ((data: string) => void) | null;
    keyHandler: ((event: KeyboardEvent) => boolean) | null;
    writes: unknown[];
    pasted: string[];
  }>,
  creates: [] as Array<{
    resolve: (id: string) => void;
    channel: { onmessage: (event: unknown) => void };
  }>,
  observers: [] as Array<() => void>,
  cols: 80,
  rows: 24,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mock.invoke,
  Channel: class { onmessage = (_event: unknown) => {}; },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    disposed = false;
    blurred = 0;
    focused = 0;
    input: ((data: string) => void) | null = null;
    keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
    writes: unknown[] = [];
    pasted: string[] = [];
    constructor(public options: { fontSize: number }) { mock.terminals.push(this); }
    loadAddon(addon: { activate?: (terminal: unknown) => void }) { addon.activate?.(this); }
    open() {}
    focus() { this.focused += 1; }
    blur() { this.blurred += 1; }
    paste(data: string) { this.pasted.push(data); }
    dispose() { this.disposed = true; }
    onData(callback: (data: string) => void) {
      this.input = callback;
      return { dispose: () => { this.input = null; } };
    }
    onResize() { return { dispose() {} }; }
    attachCustomKeyEventHandler(callback: (event: KeyboardEvent) => boolean) { this.keyHandler = callback; }
    write(data: unknown, callback?: () => void) {
      if (this.disposed) throw new Error("write after terminal disposal");
      this.writes.push(data);
      callback?.();
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    terminal: { cols: number; rows: number } | null = null;
    activate(terminal: { cols: number; rows: number }) { this.terminal = terminal; }
    fit() {
      if (this.terminal) {
        this.terminal.cols = mock.cols;
        this.terminal.rows = mock.rows;
      }
    }
    dispose() {}
  },
}));

import { TerminalSurface } from "./TerminalSurface";
import { DEFAULT_TERMINAL_FONT_SIZE, setTerminalFontSize } from "./terminalFontSize";

let root: Root | null;
let container: HTMLDivElement;
const workspace = { kind: "repo" as const, path: "C:\\work\\terminal-test" };

async function render(visible = true, active = true) {
  await act(async () => {
    root?.render(createElement(TerminalSurface, { workspace, shell: "cmd", active, visible }));
  });
}

async function resolveCreate(index: number, id: string) {
  await act(async () => { mock.creates[index].resolve(id); });
}

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button"))
    .find((element) => element.textContent?.includes(label));
  expect(button, `missing button: ${label}`).toBeDefined();
  await act(async () => { button!.click(); });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE);
  mock.invoke.mockReset();
  mock.terminals.length = 0;
  mock.creates.length = 0;
  mock.observers.length = 0;
  mock.cols = 80;
  mock.rows = 24;
  mock.invoke.mockImplementation((command: string, args: Record<string, unknown>) => {
    if (command === "terminal_create") {
      return new Promise<string>((resolve) => {
        mock.creates.push({ resolve, channel: args.onEvent as typeof mock.creates[number]["channel"] });
      });
    }
    return Promise.resolve();
  });
  vi.stubGlobal("ResizeObserver", class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; mock.observers.push(callback); }
    observe() {}
    disconnect() { mock.observers = mock.observers.filter((callback) => callback !== this.callback); }
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 800, height: 240, x: 0, y: 0, top: 0, bottom: 240, left: 0, right: 800,
    toJSON() { return {}; },
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(240);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TerminalSurface persistent session lifecycle", () => {
  it("zooms terminal text only when Ctrl is held over the terminal", async () => {
    await render();
    const host = container.querySelector<HTMLElement>(".xterm-host")!;
    const target = host.appendChild(document.createElement("div"));
    const terminal = mock.terminals[0];
    expect(terminal.options.fontSize).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(target.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }))).toBe(true);
    expect(terminal.options.fontSize).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    const ctrlWheel = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
    // Happy DOM's WheelEvent currently omits the MouseEvent modifier keys.
    Object.defineProperty(ctrlWheel, "ctrlKey", { value: true });
    expect(target.dispatchEvent(ctrlWheel)).toBe(false);
    expect(terminal.options.fontSize).toBe(DEFAULT_TERMINAL_FONT_SIZE + 1);
  });

  it("synchronizes a size measured before the native create response", async () => {
    mock.cols = 120;
    mock.rows = 40;
    await render();
    await resolveCreate(0, "first");
    expect(mock.invoke).toHaveBeenCalledWith("terminal_resize", {
      sessionId: "first", cols: 120, rows: 40,
    });
  });

  it("passes a folder workspace path as the PTY cwd", async () => {
    await act(async () => {
      root?.render(createElement(TerminalSurface, {
        workspace: { kind: "folder", path: "C:\\work\\selected-folder" },
        shell: "cmd", active: true, visible: true,
      }));
    });
    expect(mock.invoke).toHaveBeenCalledWith("terminal_create", expect.objectContaining({
      repoPath: "C:\\work\\selected-folder",
      shell: "cmd",
    }));
  });

  it("keeps an explicitly stopped session stopped until the user starts it", async () => {
    await render();
    await resolveCreate(0, "first");
    await click("セッション終了");
    expect(mock.invoke).toHaveBeenCalledWith("terminal_close", { sessionId: "first" });
    expect(mock.creates).toHaveLength(1);
    expect(container.textContent).toMatch(/起動|再起動/);
  });

  it("can restart a shell after its natural exit", async () => {
    await render();
    await resolveCreate(0, "first");
    await act(async () => { mock.creates[0].channel.onmessage({ type: "exit", code: 0 }); });
    await click("再起動");
    expect(mock.creates).toHaveLength(2);
    await resolveCreate(1, "second");
    expect(container.textContent).toContain("セッション終了");
  });

  it("closes a late-created shell after unmount and ignores late output", async () => {
    await render();
    await act(async () => { root?.unmount(); });
    root = null;
    await resolveCreate(0, "late");
    expect(mock.invoke).toHaveBeenCalledWith("terminal_close", { sessionId: "late" });
    expect(() => mock.creates[0].channel.onmessage({ type: "output", data: "eA==", bytes: 1 }))
      .not.toThrow();
  });

  it("does not resurrect an already exited shell when creation resolves later", async () => {
    await render();
    await act(async () => { mock.creates[0].channel.onmessage({ type: "exit", code: 0 }); });
    await resolveCreate(0, "exited-before-create-response");
    expect(container.textContent).toContain("再起動");
    expect(container.textContent).not.toContain("セッション終了");
  });

  it("buffers early terminal responses until the backend session id is available", async () => {
    await render();
    await act(async () => { mock.terminals[0].input?.("\x1b[1;1R"); });
    await resolveCreate(0, "first");
    expect(mock.invoke).toHaveBeenCalledWith("terminal_write", {
      sessionId: "first", data: "\x1b[1;1R",
    });
  });

  it("keeps the shell alive while hidden and resizes its PTY when shown again", async () => {
    await render();
    await resolveCreate(0, "first");
    await render(false);
    const resizeCalls = () => mock.invoke.mock.calls.filter(([command]) => command === "terminal_resize");
    const beforeHiddenResize = resizeCalls().length;
    mock.cols = 120;
    mock.rows = 40;
    await act(async () => { mock.observers.forEach((callback) => callback()); });
    expect(resizeCalls()).toHaveLength(beforeHiddenResize);
    const focusBeforeReopen = mock.terminals[0].focused;
    await render(true);
    expect(mock.terminals[0].focused).toBeGreaterThan(focusBeforeReopen);
    await act(async () => { mock.observers.forEach((callback) => callback()); });
    expect(mock.creates).toHaveLength(1);
    expect(mock.invoke).not.toHaveBeenCalledWith("terminal_close", { sessionId: "first" });
    expect(mock.invoke).toHaveBeenCalledWith("terminal_resize", {
      sessionId: "first", cols: 120, rows: 40,
    });
    expect(mock.terminals[0].blurred).toBeGreaterThan(0);
  });

  it("sends the Windows prompt newline through the live session", async () => {
    const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
    try {
    await render();
    await resolveCreate(0, "first");
    const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true });
    expect(mock.terminals[0].keyHandler?.(event)).toBe(false);
    await Promise.resolve();
    expect(mock.invoke).toHaveBeenCalledWith("terminal_write", {
      sessionId: "first", data: "\x1b\r",
    });
    } finally { platform.mockRestore(); }
  });
});

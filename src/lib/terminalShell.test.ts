import { describe, expect, it } from "vitest";

import { defaultTerminalShell, normalizeTerminalShell } from "./terminalShell";

describe("terminal shell platform defaults", () => {
  it("uses cmd only on Windows", () => {
    expect(defaultTerminalShell("Win32")).toBe("cmd");
    expect(defaultTerminalShell("MacIntel")).toBe("sh");
    expect(defaultTerminalShell("Linux x86_64")).toBe("sh");
  });

  it("does not carry Windows-only persisted shells onto Unix", () => {
    expect(normalizeTerminalShell("cmd", "MacIntel")).toBe("sh");
    expect(normalizeTerminalShell("powershell", "Linux x86_64")).toBe("sh");
    expect(normalizeTerminalShell("bash", "MacIntel")).toBe("bash");
  });
});

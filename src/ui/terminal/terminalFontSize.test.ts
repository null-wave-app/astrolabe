import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  adjustTerminalFontSize,
  getTerminalFontSize,
  setTerminalFontSize,
} from "./terminalFontSize";

describe("terminal font size", () => {
  beforeEach(() => {
    setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE);
    vi.restoreAllMocks();
  });

  it("changes by one step and stays bounded", () => {
    expect(adjustTerminalFontSize(1)).toBe(DEFAULT_TERMINAL_FONT_SIZE + 1);
    expect(adjustTerminalFontSize(-1)).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(setTerminalFontSize(999)).toBe(MAX_TERMINAL_FONT_SIZE);
    expect(adjustTerminalFontSize(1)).toBe(MAX_TERMINAL_FONT_SIZE);
    expect(setTerminalFontSize(-999)).toBe(MIN_TERMINAL_FONT_SIZE);
    expect(adjustTerminalFontSize(-1)).toBe(MIN_TERMINAL_FONT_SIZE);
  });

  it("keeps the selected size for a later terminal surface", () => {
    setTerminalFontSize(18);
    expect(getTerminalFontSize()).toBe(18);
    // The module-level value is what a newly created xterm reads.
    expect(getTerminalFontSize()).toBe(18);
  });
});

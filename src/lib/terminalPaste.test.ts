import { describe, expect, it } from "vitest";

import { quoteTerminalPath } from "./terminalPaste";

describe("quoteTerminalPath", () => {
  it("quotes PowerShell paths and preserves embedded quotes", () => {
    expect(quoteTerminalPath("C:\\fixtures\\A O'Neil\\shot.png", "powershell"))
      .toBe("'C:\\fixtures\\A O''Neil\\shot.png'");
  });

  it("quotes POSIX paths and preserves embedded quotes", () => {
    expect(quoteTerminalPath("/tmp/A O'Neil/shot.png", "bash"))
      .toBe("'/tmp/A O'\\''Neil/shot.png'");
  });

  it("quotes spaces for cmd as well", () => {
    expect(quoteTerminalPath("C:\\tmp\\A B.png", "cmd")).toBe('"C:\\tmp\\A B.png"');
  });
});


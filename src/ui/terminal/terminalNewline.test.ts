// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { getShiftEnterTerminalInput } from "./terminalNewline";

it("encodes Shift+Enter for ConPTY while preserving CSI-u on other platforms", () => {
  const key = (options: KeyboardEventInit = {}, type = "keydown") =>
    new KeyboardEvent(type, { key: "Enter", shiftKey: true, ...options });
  expect(getShiftEnterTerminalInput(key(), true)).toBe("\x1b\r");
  expect(getShiftEnterTerminalInput(key(), false)).toBe("\x1b[13;2u");
  for (const event of [key({ shiftKey: false }), key({ ctrlKey: true }), key({ altKey: true }),
    key({ metaKey: true }), key({ isComposing: true }), key({}, "keyup")]) {
    expect(getShiftEnterTerminalInput(event)).toBeNull();
  }
});

import { describe, expect, it } from "vitest";

import { describeCloneEvent, formatCloneProgressLabel, type CloneEvent, type CloneProgress } from "./clone";

describe("formatCloneProgressLabel", () => {
  it("formats the Counting objects phase (remote-side, phase 1/3)", () => {
    const p: CloneProgress = {
      phase: "Counting objects",
      current: 10,
      total: 20,
      percent: 50,
      phaseIndex: 1,
      phaseTotal: 3,
      raw: "remote: Counting objects: 50% (10/20)",
    };
    expect(formatCloneProgressLabel(p)).toBe("フェーズ (1/3): Counting objects  10/20");
  });

  it("formats the Receiving objects phase (phase 2/3)", () => {
    const p: CloneProgress = {
      phase: "Receiving objects",
      current: 620,
      total: 1000,
      percent: 62,
      phaseIndex: 2,
      phaseTotal: 3,
      raw: "Receiving objects: 62% (620/1000)",
    };
    expect(formatCloneProgressLabel(p)).toBe("フェーズ (2/3): Receiving objects  620/1000");
  });

  it("formats the Resolving deltas phase (phase 3/3)", () => {
    const p: CloneProgress = {
      phase: "Resolving deltas",
      current: 33,
      total: 100,
      percent: 33,
      phaseIndex: 3,
      phaseTotal: 3,
      raw: "Resolving deltas: 33% (33/100)",
    };
    expect(formatCloneProgressLabel(p)).toBe("フェーズ (3/3): Resolving deltas  33/100");
  });
});

describe("describeCloneEvent", () => {
  it("returns the raw text for a parsed progress event (Receiving objects)", () => {
    const event: CloneEvent = {
      type: "progress",
      phase: "Receiving objects",
      current: 620,
      total: 1000,
      percent: 62,
      phaseIndex: 2,
      phaseTotal: 3,
      raw: "Receiving objects: 62% (620/1000)",
    };
    expect(describeCloneEvent(event)).toBe("Receiving objects: 62% (620/1000)");
  });

  it("returns the raw line for an unparsed log event", () => {
    const event: CloneEvent = { type: "log", line: "Cloning into 'repo'..." };
    expect(describeCloneEvent(event)).toBe("Cloning into 'repo'...");
  });

  it("summarizes success/failure for a done event", () => {
    expect(describeCloneEvent({ type: "done", success: true })).toBe("[クローン完了]");
    expect(describeCloneEvent({ type: "done", success: false })).toBe("[クローン失敗]");
  });
});

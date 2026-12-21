import { describe, expect, it } from "vitest";

import { formatCommitDateTime } from "./commit";

describe("formatCommitDateTime — uses the author's own offset, not the viewer's TZ", () => {
  it("formats using the recorded tzOffsetMinutes regardless of host timezone", () => {
    // 2026-07-11T05:00:00Z + 9h (JST, +540min) = 2026-07-11 14:00 local.
    const utcSeconds = Date.UTC(2026, 6, 11, 5, 0, 0) / 1000;
    expect(formatCommitDateTime({ timestamp: utcSeconds, tzOffsetMinutes: 540 })).toBe(
      "2026-07-11 14:00",
    );
  });

  it("handles negative offsets and pads single-digit values", () => {
    // 2026-01-05T23:30:00Z - 5h (US Eastern, -300min) = 2026-01-05 18:30 local.
    const utcSeconds = Date.UTC(2026, 0, 5, 23, 30, 0) / 1000;
    expect(formatCommitDateTime({ timestamp: utcSeconds, tzOffsetMinutes: -300 })).toBe(
      "2026-01-05 18:30",
    );
  });

  it("rolls over to the next day when the offset pushes past midnight", () => {
    // 2026-03-01T23:00:00Z + 2h = 2026-03-02 01:00 local.
    const utcSeconds = Date.UTC(2026, 2, 1, 23, 0, 0) / 1000;
    expect(formatCommitDateTime({ timestamp: utcSeconds, tzOffsetMinutes: 120 })).toBe(
      "2026-03-02 01:00",
    );
  });
});

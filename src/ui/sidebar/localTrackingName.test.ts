import { describe, expect, it } from "vitest";

import { localTrackingName } from "./RefSidebar";

describe("localTrackingName", () => {
  it("strips the leading remote segment", () => {
    expect(localTrackingName("origin/feature/ver_2")).toBe("feature/ver_2");
  });

  it("strips the remote for a single-segment branch", () => {
    expect(localTrackingName("origin/main")).toBe("main");
  });

  it("handles alternate remote names", () => {
    expect(localTrackingName("upstream/release/1.0")).toBe("release/1.0");
  });

  it("falls back to the original name when there is no '/'", () => {
    expect(localTrackingName("main")).toBe("main");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

import { copyText } from "./clipboard";

describe("copyText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses navigator.clipboard.writeText when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await copyText("feature/foo");

    expect(writeText).toHaveBeenCalledWith("feature/foo");
  });

  it("falls back without throwing when navigator.clipboard is missing", async () => {
    vi.stubGlobal("navigator", {});

    await expect(copyText("feature/foo")).resolves.toBeUndefined();
  });

  it("falls back without throwing when navigator.clipboard.writeText rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await expect(copyText("feature/foo")).resolves.toBeUndefined();
  });
});

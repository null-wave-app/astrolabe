import { describe, expect, it, vi } from "vitest";
import { frameDocument, metadata, serveViewer, type Handshake } from "./session";
import { matches } from "./viewerRegistry";
import type { ViewerManifest } from "../../../viewer-sdk";
import example from "../../../viewer-sdk/examples/astrolabe.psd-info/manifest.json";

const modified = metadata({ path: "art/a.PSD", ref: { kind: "workdir" } }, 2, true);
const context: Handshake = { original: null, modified, mode: "preview", layout: "inline", theme: "", contentMode: "full" };
function fixture(read = vi.fn(async (_side: string) => new ArrayBuffer(2))) {
  const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null } as unknown as MessagePort;
  const stop = serveViewer(port, context, read);
  const request = (side: string) => port.onmessage?.({ data: { type: "read", id: 1, side, path: "../outside" } } as MessageEvent);
  return { request, read, port, stop };
}

describe("Viewer SDK", () => {
  it("matches the PSD example by mode and extension", () => {
    const plugin = example as ViewerManifest;
    expect(matches(plugin, "preview", modified.path)).toBe(true);
    expect(matches(plugin, "diff", "x.psb")).toBe(true);
    expect(matches(plugin, "diff", "x.psd/other")).toBe(false);
    expect(matches({ ...plugin, supports: ["preview"] }, "diff", "x.psd")).toBe(false);
  });
  it("publishes metadata before any bytes and ignores guest paths", async () => {
    const { request, read, port } = fixture();
    expect(modified).toMatchObject({ name: "a.PSD", source: "local" });
    expect(read).not.toHaveBeenCalled();
    await request("original");
    await request("__proto__");
    expect(read).not.toHaveBeenCalled();
    await request("modified");
    expect(read).toHaveBeenCalledWith("modified");
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 1, bytes: expect.any(ArrayBuffer) }, expect.any(Array));
  });
  it("denies repeated in-flight reads and drops results after disposal", async () => {
    const { request, read, stop, port } = fixture();
    const pending = request("modified");
    request("modified");
    stop();
    await pending;
    expect(read).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenLastCalledWith({ type: "close" });
    expect(port.close).toHaveBeenCalledOnce();
  });
  it("refuses growth and invalid sizes", async () => {
    const { request, port } = fixture(vi.fn(async () => new ArrayBuffer(3)));
    await request("modified");
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 1, error: expect.any(String) });
    expect(() => metadata({ path: "a", ref: { kind: "index" } }, -1, false)).toThrow();
  });
  it("places the policy and bridge ahead of guest code", () => {
    const doc = frameDocument("<main>guest</main>", "ticket");
    expect(doc).toContain("connect-src 'none'");
    expect(doc.indexOf("ticket")).toBeGreaterThan(0);
    expect(doc.indexOf("ticket")).toBeLessThan(doc.indexOf("<main>"));
  });
});

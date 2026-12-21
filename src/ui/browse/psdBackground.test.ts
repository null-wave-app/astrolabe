import { afterEach, expect, it, vi } from "vitest";
import { parsePsdBuffer } from "./psdViewer";

interface MockLayer {
  name: string;
  hidden?: boolean;
  mask?: { defaultColor?: number };
  children?: MockLayer[];
}

interface MockPsd {
  width: number;
  height: number;
  children: MockLayer[];
}

const { readPsd, composePsd, composeInputs } = vi.hoisted(() => {
  const composeInputs: MockPsd[] = [];
  const composePsd = vi.fn((psd: MockPsd, createCanvas: (width: number, height: number) => HTMLCanvasElement) => {
    const snapshot = (layers: MockLayer[]): MockLayer[] => layers.map((layer) => ({
      name: layer.name,
      hidden: layer.hidden,
      mask: layer.mask,
      children: layer.children ? snapshot(layer.children) : undefined,
    }));
    composeInputs.push({ width: psd.width, height: psd.height, children: snapshot(psd.children) });
    return createCanvas(psd.width, psd.height);
  });
  return { readPsd: vi.fn(), composePsd, composeInputs };
});
vi.mock("ag-psd", () => ({ readPsd, getCompositeImageData: vi.fn(), getLayerImageData: () => undefined }));
vi.mock("@visant/psd-engine", () => ({ composePsd }));
vi.mock("@visant/psd-engine/adapters/browser", () => ({
  createBrowserAdapter: () => ({
    createCanvas: (width: number, height: number) => {
      const canvas = document.createElement("canvas") as HTMLCanvasElement;
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
  }),
}));

function pixels(width: number, height: number, value: number) {
  const data = new Uint8ClampedArray(width * height * 4).fill(value);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { data, width, height };
}

function setupCanvas() {
  const calls: string[] = [];
  vi.stubGlobal("ImageData", class {
    constructor(public data: Uint8ClampedArray) {}
  });
  vi.stubGlobal("document", {
    createElement: () => {
      const canvas = {
        color: 0,
        getContext: () => ({
          fillStyle: "",
          fillRect() { calls.push(this.fillStyle); },
          putImageData(image: ImageData) { canvas.color = image.data[0]; },
          drawImage(layer: { color: number }) { calls.push(String(layer.color)); },
          save() {},
          restore() {},
        }),
        toDataURL: () => "preview",
      };
      return canvas;
    },
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  readPsd.mockReset();
  composePsd.mockClear();
  composeInputs.length = 0;
});

it("preserves a saved solid canvas color until its own background row is hidden", async () => {
  const calls = setupCanvas();
  readPsd.mockReturnValue({
    width: 10, height: 10, imageData: pixels(10, 10, 24),
    children: [{ name: "Ink", right: 2, bottom: 2, imageData: pixels(2, 2, 100) }],
  });
  const doc = await parsePsdBuffer(new ArrayBuffer(0));
  const [ink, background] = doc.layers;
  expect(background.name).toContain("背景");
  composePsd.mockClear();
  calls.length = 0;
  doc.compose(new Map([[ink.id, true]]));
  expect(calls).toEqual(["#181818", "0"]);
  expect(composePsd).toHaveBeenCalled();
  expect(composeInputs[composeInputs.length - 1]?.children[0].hidden).toBe(true);
  calls.length = 0;
  doc.compose(new Map([[background.id, true]]));
  expect(calls).toEqual([]);
  expect(composeInputs[composeInputs.length - 1]?.children[0].hidden).toBeUndefined();
});

it("paints an unmarked full-size bottom layer before a folder and its children", async () => {
  const calls = setupCanvas();
  readPsd.mockReturnValue({
    width: 10, height: 10, imageData: pixels(10, 10, 24),
    children: [
      { name: "original", right: 10, bottom: 10, imageData: pixels(10, 10, 24) },
      { name: "Group", blendMode: "pass through", children: [
        { name: "Back", right: 2, bottom: 2, imageData: pixels(2, 2, 100) },
        { name: "Front", right: 2, bottom: 2, imageData: pixels(2, 2, 200) },
      ] },
    ],
  });
  const doc = await parsePsdBuffer(new ArrayBuffer(0));
  expect(doc.layers.map((layer) => layer.name)).toEqual(["Group", "original"]);
  expect(doc.layers[0].children.map((layer) => layer.name)).toEqual(["Front", "Back"]);
  composePsd.mockClear();
  doc.compose(new Map());
  expect(calls).toEqual([]);
  const composed = composeInputs[composeInputs.length - 1];
  if (!composed) throw new Error("composePsd was not called");
  expect(composed.children.map((layer: { name: string }) => layer.name)).toEqual(["original", "Group"]);
  const group = composed.children[1];
  if (!group?.children) throw new Error("group children missing");
  expect(group.children.map((layer: { name: string }) => layer.name)).toEqual(["Back", "Front"]);
});

it.each([0, 3])("does not invent a background for varying color or alpha (channel %i)", async (channel) => {
  setupCanvas();
  const composite = pixels(10, 10, 24);
  composite.data[99 * 4 + channel] = 0;
  readPsd.mockReturnValue({
    width: 10, height: 10, imageData: composite,
    children: [{ name: "Ink", right: 2, bottom: 2, imageData: pixels(2, 2, 100) }],
  });
  const doc = await parsePsdBuffer(new ArrayBuffer(0));
  expect(doc.layers.map((layer) => layer.name)).toEqual(["Ink"]);
});

it("reduces hiding outside a partial mask without mutating the source", async () => {
  setupCanvas();
  const mask = { defaultColor: 0, userMaskDensity: 128 / 255 };
  readPsd.mockReturnValue({
    width: 2, height: 2, imageData: pixels(2, 2, 24),
    children: [{ name: "Ink", right: 2, bottom: 2, imageData: pixels(2, 2, 100), mask }],
  });
  await parsePsdBuffer(new ArrayBuffer(0));
  expect(composeInputs[0].children[0].mask?.defaultColor).toBe(127);
  expect(mask.defaultColor).toBe(0);
});

import { tr } from "../../lib/i18n";
import type { ContentRef } from "../../domain/diff";
import type { Side, ViewerContext, ViewerFile } from "../../../viewer-sdk";
import bridge from "../../../viewer-sdk/bridge.js?raw";

export type Source = { path: string; ref: ContentRef };
export type Selection = Record<Side, Source | null> & { mode: ViewerContext["mode"] };
export type Metadata = Omit<ViewerFile, "readBytes" | "readText">;
export type Handshake = Omit<ViewerContext, "signal" | Side> & Record<Side, Metadata | null>;
export const MAX_BYTES = 128 * 1024 * 1024;

export function metadata(file: Source, size: number, local: boolean): Metadata {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(tr("viewerSlot.couldNotCheckFileSize"));
  const { path, ref } = file;
  return {
    name: path.split(/[\\/]/).pop() ?? path, path, size,
    source: local ? "local" : ref.kind,
    ...(ref.kind === "commit" ? { commitId: ref.id } : {}),
    ...(ref.kind === "stage" ? { stage: ref.stage } : {}),
  };
}

export function frameDocument(html: string, token: string) {
  const policy = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; " +
    "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; " +
    "worker-src blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<meta name="referrer" content="no-referrer"><script>${bridge.replace("__NONCE__", token)}</script>` + html;
}

// File names, roots, revisions and limits always come from the parent selection.
export function serveViewer(port: MessagePort, context: Handshake, read: (side: Side) => Promise<ArrayBuffer>) {
  const busy = new Set<Side>();
  let closed = false;
  port.onmessage = async ({ data }) => {
    if (closed || !data || data.type !== "read" || !Number.isSafeInteger(data.id)) return;
    const { id, side } = data as { id: number; side: Side };
    if ((side !== "original" && side !== "modified") || !context[side] || busy.has(side)) {
      port.postMessage({ id, error: tr("session.thereIsNothingToReadOr") });
      return;
    }
    busy.add(side);
    try {
      const bytes = await read(side);
      if (bytes.byteLength > context[side].size) throw new Error("Size changed");
      if (!closed) port.postMessage({ id, bytes }, [bytes]);
    } catch {
      if (!closed) port.postMessage({ id, error: tr("session.cannotLoadReopenTheViewer") });
    } finally {
      busy.delete(side);
    }
  };
  port.postMessage({ type: "open", context });
  return () => {
    closed = true;
    port.onmessage = null;
    port.postMessage({ type: "close" });
    port.close();
  };
}

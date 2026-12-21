import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

import { useImagePanZoom } from "../common/useImagePanZoom";

const CHECKERBOARD: React.CSSProperties = {
  backgroundColor: "#808080",
  backgroundImage:
    "linear-gradient(45deg, rgba(0,0,0,0.18) 25%, transparent 25%)," +
    "linear-gradient(-45deg, rgba(0,0,0,0.18) 25%, transparent 25%)," +
    "linear-gradient(45deg, transparent 75%, rgba(0,0,0,0.18) 75%)," +
    "linear-gradient(-45deg, transparent 75%, rgba(0,0,0,0.18) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
};

type Result =
  | { status: "calculating" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      imageUrl: string;
      png: Blob;
      width: number;
      height: number;
      changedPixels: number;
    };

type WorkerResponse =
  | { type: "done"; blob: Blob; width: number; height: number; changedPixels: number }
  | { type: "error"; message: string };

/** Created only after the user selects 差分マップ. Leaving this mode terminates the worker and
 * revokes its generated ObjectURL, so stale work cannot replace a newer image or leak memory. */
export function ImageDiffMap({ before, after, viewportKey }: { before: string; after: string; viewportKey?: string }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>({ status: "calculating" });
  const [saving, setSaving] = useState(false);
  const [viewScale, setViewScale] = useState<"fit" | "actual">("fit");
  const [saveMessage, setSaveMessage] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const mounted = useRef(false);
  const source = viewportKey ?? `${before}\0${after}`;
  const panZoom = useImagePanZoom({ resetKey: source });

  useEffect(() => setViewScale("fit"), [source]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let imageUrl: string | null = null;
    setResult({ status: "calculating" });
    setSaveMessage("");
    setSaveFailed(false);
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL("./imageDiffWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (!active) return;
        const response = event.data;
        if (response.type === "error") {
          setResult({ status: "error", message: response.message });
          return;
        }
        imageUrl = URL.createObjectURL(response.blob);
        setResult({
          status: "ready",
          imageUrl,
          png: response.blob,
          width: response.width,
          height: response.height,
          changedPixels: response.changedPixels,
        });
      };
      worker.onerror = (event) => {
        if (!active) return;
        setResult({ status: "error", message: event.message || tr("imageDiffMap.couldNotCreateDiffMap") });
      };
      worker.postMessage({ beforeUrl: before, afterUrl: after });
    } catch (error) {
      setResult({ status: "error", message: error instanceof Error ? error.message : tr("imageDiffMap.couldNotStartTheWorker") });
    }

    return () => {
      active = false;
      worker?.terminate();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [before, after, attempt]);

  const savePng = async () => {
    if (result.status !== "ready") return;
    setSaving(true);
    setSaveMessage("");
    setSaveFailed(false);
    try {
      const path = await save({
        title: tr("imageDiffMap.saveDiffMapAsPng"),
        defaultPath: "image-diff.png",
        filters: [{ name: tr("imageDiffMap.pngImage"), extensions: ["png"] }],
      });
      if (!path) return;
      const pngBase64 = await blobToBase64(result.png);
      await invoke("save_image_diff_png", {
        path,
        pngBase64,
        width: result.width,
        height: result.height,
      });
      if (mounted.current) setSaveMessage(tr("imageDiffMap.savedPng"));
    } catch (error) {
      if (mounted.current) setSaveFailed(true);
      if (mounted.current) setSaveMessage(tr("imageDiffMap.saveFailed", String(error)));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-base-300 px-2 py-1 text-[10px]">
        {result.status === "calculating" ? (
          <span className="opacity-70">{tr("imageDiffMap.calculatingDiffMap")}</span>
        ) : result.status === "error" ? (
          <>
            <span className="min-w-0 flex-1 text-error">{result.message}</span>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {tr("browsePsdView.retry")}
            </button>
          </>
        ) : (
          <>
            <span>
              {tr("imageDiffMap.size")} {result.width} × {result.height} px
            </span>
            <span>{tr("imageDiffMap.changes")} {result.changedPixels.toLocaleString()} px</span>
            <span className="flex items-center gap-1">
              <i className="h-2.5 w-2.5 rounded-sm bg-red-500" aria-hidden="true" />{tr("imageDiffMap.redChanged")}
            </span>
            <span className="flex items-center gap-1">
              <i className="h-2.5 w-2.5 rounded-sm border border-base-content/30 bg-black" aria-hidden="true" />
              {tr("imageDiffMap.blackExactMatchNoPixelsOn")}
            </span>
            <span className="join" aria-label={tr("imageDiffMap.zoom")}>
              <button
                type="button"
                className={`join-item btn btn-xs ${viewScale === "fit" ? "btn-active" : "btn-ghost"}`}
                aria-pressed={viewScale === "fit"}
                onClick={() => { setViewScale("fit"); panZoom.reset(); }}
              >
                {tr("imageDiffMap.entireImage")}
              </button>
              <button
                type="button"
                className={`join-item btn btn-xs ${viewScale === "actual" ? "btn-active" : "btn-ghost"}`}
                aria-pressed={viewScale === "actual"}
                onClick={() => { setViewScale("actual"); panZoom.reset(); }}
              >
                100%
              </button>
            </span>
            <button type="button" className="btn btn-xs btn-ghost" disabled={saving} onClick={() => void savePng()}>
              {saving ? tr("imageDiffMap.saving") : tr("imageDiffMap.savePng")}
            </button>
            {saveMessage && <span className={saveFailed ? "text-error" : "text-success"}>{saveMessage}</span>}
          </>
        )}
      </div>
      <div
        className={`relative flex min-h-0 min-w-0 flex-1 overflow-hidden p-2 ${
          viewScale === "actual" ? "items-start justify-start" : "items-center justify-center"
        }`}
        style={{ ...CHECKERBOARD, ...panZoom.viewportStyle }}
        {...panZoom.handlers}
      >
        {result.status === "ready" ? (
          <img
            src={result.imageUrl}
            alt={tr("imageDiffMap.aDiffMapWithExactMatch", result.width, result.height, result.changedPixels.toLocaleString())}
            className={viewScale === "actual" ? "max-h-none max-w-none shrink-0 object-none" : "max-h-full max-w-full object-contain"}
            draggable={false}
            style={{
              imageRendering: "pixelated",
              ...panZoom.transformStyle,
              ...(viewScale === "actual" ? { width: result.width, height: result.height } : {}),
            }}
          />
        ) : result.status === "error" ? (
          <p className="max-w-2xl p-4 text-center text-xs text-error">{result.message}</p>
        ) : (
          <span className="loading loading-spinner loading-md text-primary" aria-label={tr("imageDiffMap.calculating")} />
        )}
      </div>
      <p className="shrink-0 border-t border-base-300 px-2 py-1 text-[10px] opacity-60">
        {tr("imageDiffMap.comparesBrowserDecodedRgbaPixelsWith")}
      </p>
    </div>
  );
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(tr("imageDiffMap.couldNotReadPngData")));
        return;
      }
      const comma = reader.result.indexOf(",");
      if (comma < 0) {
        reject(new Error(tr("imageDiffMap.couldNotEncodePngDataAs")));
        return;
      }
      resolve(reader.result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error(tr("imageDiffMap.couldNotReadPngData")));
    reader.readAsDataURL(blob);
  });
}

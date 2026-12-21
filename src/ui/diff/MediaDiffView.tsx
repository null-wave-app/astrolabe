import { tr } from "../../lib/i18n";
import { ResetViewportButton } from "../common/ResetViewportButton";
import { VideoPlayer, VideoViewport } from "./VideoViewport";
import { useVideoSync } from "./useVideoSync";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { ContentRef } from "../../domain/diff";
import { useAppStore } from "../../store/app";
import { useImagePanZoom, type ImagePanZoomResult, type ImagePanZoomState } from "../common/useImagePanZoom";
import { ImageDiffMap } from "./ImageDiffMap";
import { mediaKind, type MediaKind } from "./mediaKind";

/** 透明部分が見えるようにするチェッカーボード背景（テーマ非依存の中間グレー）。 */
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

const NOTE = "flex flex-1 items-center justify-center p-4 text-xs opacity-70";
const TAG =
  "pointer-events-none absolute z-10 rounded bg-base-100/85 px-1.5 py-0.5 text-[10px] font-medium shadow";

/** 比較対象の片側（変更前 or 変更後）。data URL の取得元は問わない（ファイル / xlsx パーツ等）。 */
export interface MediaSide {
  present: boolean;
  loading: boolean;
  /** data URL（取得成功時）。null = プレビュー不可（大きすぎ/非対応）。 */
  url: string | null;
}

function useSide(
  repoPath: string | null,
  path: string | undefined,
  ref: ContentRef | null | undefined,
): MediaSide {
  const present = Boolean(repoPath && path && ref);
  const query = useQuery({
    queryKey: ["fileDataUrl", repoPath, path, ref],
    queryFn: () => workspace.fileDataUrl(path as string, ref as ContentRef),
    enabled: present,
  });
  if (!present) return { present: false, loading: false, url: null };
  return { present: true, loading: query.isLoading, url: query.data ?? null };
}

/** 変更前 / 変更後 の小さいラベル。 */
function Label({ text, className }: { text: string; className: string }) {
  return <span className={`${TAG} ${className}`}>{text}</span>;
}

/**
 * 画像の before/after ワイプ比較。after(変更後) が下地としてボックスを満たし、
 * before(変更前) を左側だけ clip-path で切り出して重ねる。縦の仕切りをドラッグして
 * 露出範囲を変える。
 */
function ImageWipe({ before, after, viewportKey }: { before: string; after: string; viewportKey?: string }) {
  const [pct, setPct] = useState(50); // before を左から何 % 見せるか
  const boxRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const panZoom = useImagePanZoom({ resetKey: viewportKey ?? `${before}\0${after}` });

  const moveTo = (clientX: number) => {
    const box = boxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = ((clientX - rect.left) / rect.width) * 100;
    setPct(Math.max(0, Math.min(100, next)));
  };

  return (
    <div
      ref={boxRef}
      className="relative flex min-h-0 flex-1 select-none items-center justify-center overflow-hidden"
      style={{ ...CHECKERBOARD, ...panZoom.viewportStyle }}
      {...panZoom.handlers}
      onPointerMove={(e) => {
        panZoom.handlers.onPointerMove(e);
        if (dragging.current) moveTo(e.clientX);
      }}
      onPointerUp={(e) => {
        panZoom.handlers.onPointerUp(e);
        dragging.current = false;
      }}
      onPointerCancel={(e) => {
        panZoom.handlers.onPointerCancel(e);
        dragging.current = false;
      }}
    >
      <ResetViewportButton viewport={panZoom} />
      {/* 下地: 変更後（全体表示） */}
      <img src={after} alt={tr("htmlPreviewView.after")} className="max-h-full max-w-full object-contain" draggable={false} style={panZoom.transformStyle} />
      {/* 重ね: 変更前（左 pct% だけ clip して表示） */}
      <div
        className="absolute inset-0 flex items-center justify-center"
        style={{ clipPath: `inset(0 ${100 - pct}% 0 0)`, ...CHECKERBOARD }}
      >
        <img src={before} alt={tr("htmlPreviewView.before")} className="max-h-full max-w-full object-contain" draggable={false} style={panZoom.transformStyle} />
      </div>

      <Label text={tr("htmlPreviewView.before")} className="left-1 top-1" />
      <Label text={tr("htmlPreviewView.after")} className="right-1 top-1" />

      {/* ドラッグ用の縦仕切り + ハンドル */}
      <div className="absolute inset-y-0 z-20" style={{ left: `calc(${pct}% - 1px)` }}>
        <div className="h-full w-0.5 bg-primary/90" />
        <div
          role="slider"
          aria-label={tr("mediaDiffView.wipePosition")}
          aria-valuenow={Math.round(pct)}
          aria-valuemin={0}
          aria-valuemax={100}
          tabIndex={0}
          className="absolute top-1/2 left-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full bg-primary text-primary-content shadow"
          onPointerDown={(e) => {
            dragging.current = true;
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
            moveTo(e.clientX);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setPct((p) => Math.max(0, p - 2));
            else if (e.key === "ArrowRight") setPct((p) => Math.min(100, p + 2));
          }}
        >
          <span className="text-[10px] leading-none">↔</span>
        </div>
      </div>
    </div>
  );
}

/**
 * ページモード: 変更前 / 変更後 の片方だけを全面表示し、クリック / ← → / Space、または
 * ‹ › ボタンで旧⇔新を瞬間トグルする。同じ枠に重ねる（両方 mount して表示だけ切替）ので、
 * 素早く切り替えると残像で差分が目視しやすい（ワイプの高速ドラッグの代替）。
 */
function useComparisonViewports(before: string | null, after: string | null, syncViewport: boolean, viewportKey?: string) {
  const [sharedState, setSharedState] = useState<ImagePanZoomState | null>(null);
  const beforePanZoom = useImagePanZoom({
    resetKey: viewportKey ?? before ?? tr("htmlPreviewView.before"),
    sharedState: syncViewport ? sharedState : null,
    onSharedStateChange: syncViewport ? setSharedState : undefined,
  });
  const afterPanZoom = useImagePanZoom({
    resetKey: viewportKey ?? after ?? tr("htmlPreviewView.after"),
    sharedState: syncViewport ? sharedState : null,
    onSharedStateChange: syncViewport ? setSharedState : undefined,
  });

  // When sync is enabled after independent interaction, use the before pane
  // as the anchor and align the after pane to it. Disabling sync leaves each
  // hook's local state intact for independent operation.
  useEffect(() => {
    if (syncViewport && sharedState === null) {
      setSharedState({ scale: beforePanZoom.scale, x: beforePanZoom.offsetX, y: beforePanZoom.offsetY });
    } else if (!syncViewport && sharedState !== null) {
      setSharedState(null);
    }
  }, [beforePanZoom.offsetX, beforePanZoom.offsetY, beforePanZoom.scale, sharedState, syncViewport]);

  return { beforePanZoom, afterPanZoom };
}

function ImagePage({ before, after, syncViewport, viewportKey }: { before: string; after: string; syncViewport: boolean; viewportKey?: string }) {
  const [showNew, setShowNew] = useState(true);
  // Keep a viewport per revision. Flipping between before/after therefore
  // preserves each image's own pan and zoom instead of resetting or copying it.
  const { beforePanZoom, afterPanZoom } = useComparisonViewports(before, after, syncViewport, viewportKey);
  const panZoom = showNew ? afterPanZoom : beforePanZoom;
  const toggle = () => setShowNew((v) => !v);
  return (
    <div
      className="relative flex min-h-0 flex-1 select-none items-center justify-center overflow-hidden outline-none"
      style={{ ...CHECKERBOARD, ...panZoom.viewportStyle }}
      {...panZoom.handlers}
      tabIndex={0}
      role="button"
      aria-label={tr("htmlPreviewView.toggleBeforeAfter")}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          toggle();
        }
      }}
    >
      <ResetViewportButton viewport={panZoom} />
      {/* 両方を同じ枠に重ねて表示だけ切替（瞬間切替・残像比較）。 */}
      <img
        src={before}
        alt={tr("htmlPreviewView.before")}
        draggable={false}
        className={`max-h-full max-w-full object-contain ${showNew ? "hidden" : ""}`}
        style={beforePanZoom.transformStyle}
      />
      <img
        src={after}
        alt={tr("htmlPreviewView.after")}
        draggable={false}
        className={`max-h-full max-w-full object-contain ${showNew ? "" : "hidden"}`}
        style={afterPanZoom.transformStyle}
      />

      <Label
        text={showNew ? tr("htmlPreviewView.after") : tr("htmlPreviewView.before")}
        className={`left-1 top-1 font-semibold ${showNew ? "text-green-500" : "text-red-500"}`}
      />

      <button
        type="button"
        aria-label={tr("mediaDiffView.switchPrevious")}
        className="btn btn-circle btn-sm absolute left-1 top-1/2 -translate-y-1/2"
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
      >
        ‹
      </button>
      <button
        type="button"
        aria-label={tr("mediaDiffView.switchNext")}
        className="btn btn-circle btn-sm absolute right-1 top-1/2 -translate-y-1/2"
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
      >
        ›
      </button>
    </div>
  );
}

/** 単一画像（新規/削除、または片側のみ取得できたとき）。 */
function SingleImage({
  url,
  label,
  labelClass = "",
  viewportKey,
}: {
  viewportKey?: string;
  url: string;
  label: string;
  labelClass?: string;
}) {
  const panZoom = useImagePanZoom({ resetKey: viewportKey ?? url });
  return (
    <div
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      style={{ ...CHECKERBOARD, ...panZoom.viewportStyle }}
      {...panZoom.handlers}
    >
      <ResetViewportButton viewport={panZoom} />
      <Label text={label} className={`left-1 top-1 ${labelClass}`} />
      <img src={url} alt={label} className="max-h-full max-w-full object-contain" draggable={false} style={panZoom.transformStyle} />
    </div>
  );
}

/**
 * 2 ペア比較（変更前 / 変更後）の並べる向き。アプリ全体の diffViewMode に追従する。
 * - "horizontal": 左右（`flex-row`）＝ Side-by-side。縦長メディア向き。
 * - "vertical":   上下（`flex-col`）＝ Inline。横長の動画/画像で各ペインを全幅に使える。
 */
type CompareOrientation = "horizontal" | "vertical";

/** 向きに応じた「並べる」コンテナ / セルの Tailwind クラスを返す。 */
function orientationClasses(orientation: CompareOrientation) {
  return orientation === "vertical"
    ? {
        // 上下に積む。仕切りは水平線（divide-y）。
        container: "flex min-h-0 min-w-0 flex-1 flex-col divide-y divide-base-300",
        cell: "flex min-h-0 min-w-0 flex-1 flex-col",
      }
    : {
        // 左右に並べる（従来の挙動）。仕切りは縦線（divide-x）。
        container: "flex min-h-0 min-w-0 flex-1 flex-row divide-x divide-base-300",
        cell: "flex min-h-0 min-w-0 flex-1 flex-col",
      };
}

/**
 * 画像を並べて表示（ワイプの代替）。orientation="horizontal" で左右、"vertical" で上下。
 */
function ImagesSideBySide({
  before,
  after,
  orientation,
  syncViewport,
  viewportKey,
}: {
  viewportKey?: string;
  before: string | null;
  after: string | null;
  orientation: CompareOrientation;
  syncViewport: boolean;
}) {
  const { beforePanZoom, afterPanZoom } = useComparisonViewports(before, after, syncViewport, viewportKey);

  const cls = orientationClasses(orientation);
  const cell = (url: string | null, label: string, panZoom: ImagePanZoomResult) => (
    <div className={cls.cell}>
      <div className="border-b border-base-300 px-2 py-0.5 text-[10px] opacity-70">{label}</div>
      <ImageSideCell url={url} label={label} panZoom={panZoom} />
    </div>
  );
  return (
    <div className={cls.container}>
      {cell(before, tr("htmlPreviewView.before"), beforePanZoom)}
      {cell(after, tr("htmlPreviewView.after"), afterPanZoom)}
    </div>
  );
}

function ImageSideCell({ url, label, panZoom }: { url: string | null; label: string; panZoom: ImagePanZoomResult }) {
  return (
    <div
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      style={{ ...CHECKERBOARD, ...panZoom.viewportStyle }}
      {...panZoom.handlers}
    >
      <ResetViewportButton viewport={panZoom} />
      {url ? (
        <img src={url} alt={label} className="max-h-full max-w-full object-contain" draggable={false} style={panZoom.transformStyle} />
      ) : (
        <span className="text-[10px] opacity-70">{tr("mediaDiffView.none")}</span>
      )}
    </div>
  );
}

function SyncToggle({ enabled, onChange, disabled = false, video = false }: {
  enabled: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  video?: boolean;
}) {
  const actions = video ? tr("mediaDiffView.zoomPanPlayPauseSeek") : tr("mediaDiffView.panZoom");
  return (
    <div className="join" role="group" aria-label={actions + tr("mediaDiffView.controls")}>
      {[true, false].map((sync) => {
        const selected = (disabled || enabled) === sync;
        return (
          <button
            key={String(sync)}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            className={`join-item btn btn-xs ${selected ? "btn-primary" : "btn-ghost border border-base-300"}`}
            title={disabled ? tr("mediaDiffView.thisDisplayModeSharesOneViewport") :
              tr("mediaDiffView.theBeforeAndAfter", actions, sync ? tr("mediaDiffView.sync") : tr("mediaDiffView.operateIndividually"))}
            onClick={() => onChange(sync)}
          >
            {sync ? tr("mediaDiffView.sync") : tr("mediaDiffView.individualActions")}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 動画を並べて表示（片側のみのときはその 1 つ）。orientation="horizontal" で左右、
 * "vertical" で上下。横長動画は上下（Inline）にすると各ペインが全幅を使えて見やすい。
 */
function VideosSideBySide({
  before,
  after,
  orientation,
}: {
  before: string | null;
  after: string | null;
  orientation: CompareOrientation;
}) {
  const both = before !== null && after !== null;
  const [linked, setLinked] = useState(true);
  const { beforePanZoom, afterPanZoom } = useComparisonViewports(before, after, both && linked);
  const { left, right, sync } = useVideoSync(both && linked, before, after);
  const cls = orientationClasses(orientation);
  const cell = (url: string, label: string, labelClass: string, original: boolean) => (
    <div className={cls.cell}>
      <div className="border-b border-base-300 px-2 py-0.5">
        <span className={`rounded px-1 text-[0.65rem] font-semibold ${labelClass}`}>{label}</span>
      </div>
      {both ? (
        <VideoPlayer
          url={url}
          videoRef={original ? left : right}
          panZoom={original ? beforePanZoom : afterPanZoom}
          sync={sync}
        />
      ) : <VideoViewport url={url} />}
    </div>
  );
  return (
    <>
      {both && (
        <div className="flex items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
          <SyncToggle enabled={linked} onChange={setLinked} video />
        </div>
      )}
      <div className={cls.container}>
        {before && cell(before, both ? tr("htmlPreviewView.before") : tr("customThemeEditor.delete"), both ? "opacity-70" : "text-red-500", true)}
        {after && cell(after, both ? tr("htmlPreviewView.after") : tr("fileStatusIcon.new"), both ? "opacity-70" : "text-green-500", false)}
      </div>
    </>
  );
}

export interface MediaDiffViewProps {
  path: string;
  originalRef: ContentRef | null;
  originalPath: string;
  modifiedRef: ContentRef | null;
  modifiedPath: string;
}

/**
 * 画像/動画の before/after 比較の描画本体（データ取得済みの MediaSide を受け取る）。
 * MediaDiffView（リポジトリのファイル差分。fileDataUrl 経由）と、xlsx 埋め込み画像の
 * 差分（spreadsheetPart 経由。SpreadsheetGridView）の両方から共有される。
 * - 画像・両側あり: before/after ワイプ（縦仕切りドラッグ）。ワイプ/ページ/並べて をトグル。
 * - 画像・片側のみ: 追加/削除ラベル付きの単一画像。
 * - 動画: 変更前後の拡縮・移動・再生操作を同期または個別に切り替える（ワイプ非対応）。
 *
 * 「並べて」比較の向き（動画・画像の「並べて」サブモード）は、アプリ全体の diffViewMode
 * トグル（Inline / Side-by-side）に追従する:
 * - diffViewMode === "inline"     → 上下（`flex-col`）。横長の動画/画像で各ペインが全幅を使える。
 * - diffViewMode === "sideBySide" → 左右（`flex-row`）。従来どおり。
 * 画像のワイプ/ページは 1 枠に重ねて比較する方式なので向きの概念がなく、diffViewMode の
 * 影響を受けない（内部トグルのまま）。片側のみ（browse の単一表示）も向きは無関係。
 */
/**
 * 音声 1 本ぶんのプレイヤー。data URL をそのまま <audio> に渡す。
 * ブラウザ標準のコントロールを使う（再生/シーク/音量が一通り揃うため自前実装は不要）。
 * url が無い（大きすぎ/非対応）場合はその旨だけ出す。
 */
function AudioPlayer({ label, url }: { label: string; url: string | null }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs opacity-60">{label}</span>
      {url === null ? (
        <span className="text-xs opacity-50">{tr("browseMediaView.previewUnavailable")}</span>
      ) : (
        <audio controls preload="metadata" src={url} className="w-full max-w-xl" />
      )}
    </div>
  );
}

export function MediaCompareBody({
  kind,
  original,
  modified,
  viewportKey,
}: {
  /** Layer recomposition changes pixels, not the identity of the PSD. */
  viewportKey?: string;
  kind: MediaKind;
  original: MediaSide;
  modified: MediaSide;
}) {
  const [mode, setMode] = useState<"wipe" | "page" | "sideBySide" | "diffMap">("wipe");
  const [syncViewport, setSyncViewport] = useState(true);
  // アプリ全体の Inline / Side-by-side トグル → 「並べて」比較の向きに写像。
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  const orientation: CompareOrientation = diffViewMode === "inline" ? "vertical" : "horizontal";

  // どちらの側も存在しない（本来起きない）
  if (!original.present && !modified.present) {
    return <div className={NOTE}>{tr("browseMediaView.previewUnavailable")}</div>;
  }

  // 存在する側がまだ読み込み中
  if ((original.present && original.loading) || (modified.present && modified.loading)) {
    return <div className={NOTE}>{tr("app.loading")}</div>;
  }

  const origUrl = original.url;
  const modUrl = modified.url;

  // 存在する側が全て null（大きすぎ/非対応）
  if ((!original.present || origUrl === null) && (!modified.present || modUrl === null)) {
    return <div className={NOTE}>{tr("browseMediaView.previewUnavailable")}</div>;
  }

  if (kind === "video") {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <VideosSideBySide before={origUrl} after={modUrl} orientation={orientation} />
      </div>
    );
  }

  // ── 音声 ──
  // 画像の wipe / page のような重ね合わせは音では意味を持たないので、
  // 旧/新をそれぞれ独立したプレイヤーとして並べるだけにする。
  // webview がデコードできる形式（wav / mp3 / ogg / m4a など）はそのまま鳴る。
  if (kind === "audio") {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {original.present && (
          <AudioPlayer label={modified.present ? tr("htmlPreviewView.before") : tr("customThemeEditor.delete")} url={origUrl} />
        )}
        {modified.present && (
          <AudioPlayer label={original.present ? tr("htmlPreviewView.after") : tr("fileStatusIcon.new")} url={modUrl} />
        )}
      </div>
    );
  }

  // ── 画像 ──
  const bothImages = origUrl !== null && modUrl !== null && original.present && modified.present;
  const canSeparateViewports = mode === "sideBySide" || mode === "page";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {bothImages && (
        <div className="flex flex-wrap items-center gap-1 border-b border-base-300 px-2 py-1 text-xs">
          <div className="join">
            <button
              type="button"
              aria-pressed={mode === "wipe"}
              className={`join-item btn btn-xs ${mode === "wipe" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setMode("wipe")}
            >
              {tr("mediaDiffView.wipe")}
            </button>
            <button
              type="button"
              aria-pressed={mode === "page"}
              className={`join-item btn btn-xs ${mode === "page" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setMode("page")}
            >
              {tr("mediaDiffView.page")}
            </button>
            <button
              type="button"
              aria-pressed={mode === "sideBySide"}
              className={`join-item btn btn-xs ${mode === "sideBySide" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setMode("sideBySide")}
            >
              {tr("mediaDiffView.sideBySide")}
            </button>
            <button
              type="button"
              aria-pressed={mode === "diffMap"}
              className={`join-item btn btn-xs ${mode === "diffMap" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setMode("diffMap")}
              title={tr("mediaDiffView.compareBrowserDecodedRgbaPixelsWith")}
            >
              {tr("mediaDiffView.diffMap")}
            </button>
          </div>
          <SyncToggle enabled={syncViewport} onChange={setSyncViewport} disabled={!canSeparateViewports} />
        </div>
      )}

      {bothImages ? (
        mode === "wipe" ? (
          <ImageWipe viewportKey={viewportKey} before={origUrl as string} after={modUrl as string} />
        ) : mode === "page" ? (
          <ImagePage viewportKey={viewportKey} before={origUrl as string} after={modUrl as string} syncViewport={syncViewport} />
        ) : mode === "diffMap" ? (
          <ImageDiffMap viewportKey={viewportKey} before={origUrl as string} after={modUrl as string} />
        ) : (
          <ImagesSideBySide viewportKey={viewportKey} before={origUrl} after={modUrl} orientation={orientation} syncViewport={syncViewport} />
        )
      ) : origUrl !== null ? (
        <SingleImage
          viewportKey={viewportKey}
          url={origUrl}
          label={modified.present ? tr("htmlPreviewView.before") : tr("customThemeEditor.delete")}
          labelClass={modified.present ? "" : "text-red-500 font-semibold"}
        />
      ) : (
        <SingleImage
          viewportKey={viewportKey}
          url={modUrl as string}
          label={original.present ? tr("htmlPreviewView.after") : tr("fileStatusIcon.new")}
          labelClass={original.present ? "" : "text-green-500 font-semibold"}
        />
      )}
    </div>
  );
}

/**
 * 画像/動画ファイルの差分を「テキスト diff の代わりに」ビジュアルプレビューで見せる。
 * リポジトリ上のファイルを対象に fileDataUrl で取得し、描画は MediaCompareBody に委譲する。
 */
export function MediaDiffView({
  path,
  originalRef,
  originalPath,
  modifiedRef,
  modifiedPath,
}: MediaDiffViewProps) {
  const repoPath = useAppStore((s) => s.repoPath);

  const original = useSide(repoPath, originalPath, originalRef);
  const modified = useSide(repoPath, modifiedPath, modifiedRef);
  const kind = mediaKind(path);

  if (!kind) {
    return <div className={NOTE}>{tr("browseMediaView.previewUnavailable")}</div>;
  }

  return <MediaCompareBody kind={kind} original={original} modified={modified} />;
}

import { tr } from "../../lib/i18n";
import type { VideoSync } from "./useVideoSync";
import { useEffect, useRef, useState, type ChangeEvent, type RefObject } from "react";

import { ResetViewportButton } from "../common/ResetViewportButton";
import { useImagePanZoom, type ImagePanZoomResult } from "../common/useImagePanZoom";

export interface VideoViewportProps {
  url: string;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * A video preview whose picture can be zoomed with the wheel and moved by
 * dragging. Controls stay outside the transformed element so seeking, volume,
 * and fullscreen remain usable at every zoom level.
 */
export function VideoViewport({ url }: VideoViewportProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const panZoom = useImagePanZoom({ resetKey: url });
  return <VideoPlayer url={url} videoRef={videoRef} panZoom={panZoom} />;
}

export function VideoPlayer({ url, videoRef, panZoom, sync }: VideoViewportProps & {
  videoRef: RefObject<HTMLVideoElement | null>;
  panZoom: ImagePanZoomResult;
  sync?: VideoSync;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [localPlaying, setPlaying] = useState(false);
  const playing = sync?.playing ?? localPlaying;
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setDuration(0);
    setCurrentTime(0);
    setPlaybackError(false);
  }, [url]);

  const togglePlay = () => {
    if (sync) return sync.toggle();
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => setPlaying(false));
    } else {
      video.pause();
    }
  };

  const seek = (event: ChangeEvent<HTMLInputElement>) => {
    const nextTime = Number(event.currentTarget.value);
    const video = videoRef.current;
    if (!video || !Number.isFinite(nextTime)) return;
    if (sync) sync.seek(nextTime);
    else video.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const changeVolume = (event: ChangeEvent<HTMLInputElement>) => {
    const nextVolume = Number(event.currentTarget.value);
    const video = videoRef.current;
    if (!video || !Number.isFinite(nextVolume)) return;
    video.volume = nextVolume;
    video.muted = nextVolume === 0;
    setVolume(nextVolume);
    setMuted(nextVolume === 0);
  };

  const toggleMuted = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  };

  const toggleFullscreen = async () => {
    const host = hostRef.current;
    if (!host) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen?.();
    } else {
      await host.requestFullscreen?.();
    }
  };

  return (
    <div ref={hostRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base-200">
      <div
        className="relative flex min-h-0 flex-1 select-none items-center justify-center overflow-hidden"
        style={panZoom.viewportStyle}
        {...panZoom.handlers}
        onClick={togglePlay}
      >
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video
          ref={videoRef}
          src={url}
          preload="metadata"
          playsInline
          aria-label={tr("videoViewport.video")}
          className="max-h-full max-w-full object-contain"
          style={panZoom.transformStyle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={(event) => { setPlaying(false); sync?.update(event.currentTarget); }}
          onError={() => setPlaybackError(true)}
          onLoadedMetadata={(event) => {
            setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0);
          }}
          onSeeking={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onTimeUpdate={(event) => {
            setCurrentTime(event.currentTarget.currentTime);
            sync?.update(event.currentTarget);
          }}
          onVolumeChange={(event) => {
            setVolume(event.currentTarget.volume);
            setMuted(event.currentTarget.muted);
          }}
        />
        <ResetViewportButton viewport={panZoom} />
        {playbackError && (
          <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-base-100/90 px-3 py-2 text-xs shadow">
            {tr("videoViewport.couldNotPlayTheVideo")}
          </span>
        )}
      </div>

      <div
        className="flex shrink-0 flex-wrap items-center gap-1 border-t border-base-300 bg-base-100/95 px-2 py-1 text-xs"
        data-image-viewport-control
        aria-label={tr("videoViewport.videoControls")}
      >
        <button type="button" className="btn btn-xs btn-ghost" aria-label={playing ? tr("videoViewport.pause") : tr("videoViewport.play")} onClick={togglePlay}>
          {playing ? "❚❚" : "▶"}
        </button>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.01}
          value={Math.min(currentTime, duration || 0)}
          disabled={duration <= 0}
          aria-label={tr("videoViewport.seek")}
          className="range range-xs min-w-0 flex-1"
          onChange={seek}
        />
        <span className="min-w-16 text-center tabular-nums opacity-75" aria-live="off">
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>
        <button type="button" className="btn btn-xs btn-ghost" aria-label={muted ? tr("videoViewport.unmute") : tr("videoViewport.mute")} onClick={toggleMuted}>
          {muted ? "🔇" : "🔊"}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={muted ? 0 : volume}
          aria-label={tr("videoViewport.volume")}
          className="range range-xs w-20"
          onChange={changeVolume}
        />
        <button type="button" className="btn btn-xs btn-ghost" aria-label={tr("videoViewport.fullscreen")} onClick={() => void toggleFullscreen()}>
          ⛶
        </button>
      </div>
    </div>
  );
}

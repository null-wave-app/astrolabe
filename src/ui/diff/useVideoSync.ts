import { useEffect, useRef, useState } from "react";

function duration(video: HTMLVideoElement) {
  return Number.isFinite(video.duration) ? video.duration : Infinity;
}

function seekTo(video: HTMLVideoElement, seconds: number) {
  const target = Math.min(seconds, duration(video));
  if (video.currentTime !== target) video.currentTime = target;
}

export interface VideoSync {
  playing: boolean;
  toggle: () => void;
  seek: (seconds: number) => void;
  update: (video: HTMLVideoElement) => void;
}

/** Issue commands once for the pair, without echoing play/seek events between elements. */
export function useVideoSync(enabled: boolean, before: string | null, after: string | null) {
  const left = useRef<HTMLVideoElement>(null);
  const right = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const generation = useRef(0);

  function pair() {
    const a = left.current;
    const b = right.current;
    if (!a || !b) return null;
    // Use the longer timeline so the other video can hold its last frame.
    return duration(a) >= duration(b) ? [a, b] : [b, a];
  }

  function apply(seconds: number, play: boolean) {
    const videos = pair();
    if (!videos) return;
    const request = ++generation.current;
    const running = play && seconds < duration(videos[0]);
    setPlaying(running);
    for (const video of videos) {
      seekTo(video, seconds);
      if (!running || seconds >= duration(video)) {
        if (!video.paused) video.pause();
      } else if (video.paused || video.ended) {
        void video.play().catch(() => {
          if (request !== generation.current) return;
          setPlaying(false);
          for (const item of videos) item.pause();
        });
      }
    }
  }

  useEffect(() => {
    // Rejoin at the before pane's position. Switching to independent operation
    // leaves both current frames and playback states intact.
    const anchor = left.current;
    if (enabled && anchor && right.current) {
      apply(anchor.currentTime, !anchor.paused && !anchor.ended);
    }
    return () => { generation.current++; };
  }, [enabled, before, after]);

  const sync: VideoSync | undefined = enabled ? {
    playing,
    toggle() {
      const clock = pair()?.[0];
      if (!clock) return;
      const replay = !playing && (clock.ended || clock.currentTime >= duration(clock));
      apply(replay ? 0 : clock.currentTime, !playing);
    },
    seek(seconds) { apply(seconds, playing); },
    update(video) {
      const videos = pair();
      if (!playing || !videos || video !== videos[0]) return;
      const follower = videos[1];
      if (video.ended) {
        apply(video.currentTime, false);
        return;
      }
      if (video.seeking || follower.seeking) return;
      const target = Math.min(video.currentTime, duration(follower));
      // Avoid a decoder seek on every timeupdate for normal frame-level jitter.
      if (Math.abs(follower.currentTime - target) > 0.08) seekTo(follower, target);
    },
  } : undefined;
  return { left, right, sync };
}

import { describe, expect, it } from "vitest";

import { mediaKind } from "./mediaKind";

describe("mediaKind", () => {
  it("detects image extensions (case-insensitive)", () => {
    for (const p of [
      "a.png",
      "photo.JPG",
      "x/y/z.jpeg",
      "anim.gif",
      "pic.webp",
      "old.bmp",
      "icon.svg",
      "fav.ico",
      "next.avif",
    ]) {
      expect(mediaKind(p)).toBe("image");
    }
  });

  it("detects video extensions (case-insensitive)", () => {
    for (const p of ["clip.mp4", "movie.WEBM", "phone.mov", "apple.m4v", "theora.ogv"]) {
      expect(mediaKind(p)).toBe("video");
    }
  });

  it("returns null for non-media files", () => {
    for (const p of ["main.ts", "README.md", "style.css", "data.json", "Makefile"]) {
      expect(mediaKind(p)).toBeNull();
    }
  });

  it("returns null for missing/edge inputs", () => {
    expect(mediaKind(null)).toBeNull();
    expect(mediaKind(undefined)).toBeNull();
    expect(mediaKind("")).toBeNull();
    expect(mediaKind("noext")).toBeNull();
    expect(mediaKind("trailingdot.")).toBeNull();
    expect(mediaKind(".pnghidden")).toBeNull(); // no extension after the leading dot
  });
});

describe("音声", () => {
  it("webview で鳴る主要な音声拡張子を audio と判定する", () => {
    for (const ext of ["wav", "mp3", "ogg", "oga", "m4a", "aac", "flac", "opus"]) {
      expect(mediaKind(`sound.${ext}`)).toBe("audio");
    }
  });

  it("大文字でも判定できる", () => {
    expect(mediaKind("SOUND.WAV")).toBe("audio");
    expect(mediaKind("track.MP3")).toBe("audio");
  });

  it("音声でない拡張子は audio にしない", () => {
    expect(mediaKind("a.txt")).toBeNull();
    expect(mediaKind("a.mp4")).toBe("video");
    expect(mediaKind("a.png")).toBe("image");
  });
});

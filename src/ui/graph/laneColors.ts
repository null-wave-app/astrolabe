import { LANE_PALETTE_SIZE } from "../../graph/engine";
import type { ColorIndex } from "../../graph/layout";

// 描画層が持つレーンカラーパレット（設計メモ §3.2: 色は ColorIndex → 描画層が解決）。
// LANE_PALETTE_SIZE（graph/engine.ts）と同じ長さにして 1:1 対応させる。
const PALETTE: string[] = [
  "#4f9dff", // blue
  "#ff7a7a", // red
  "#63d68a", // green
  "#f7c948", // yellow
  "#c98bff", // purple
  "#3ecfd6", // cyan
  "#ff9f4d", // orange
  "#ff6fc4", // pink
  "#8ea9ff", // indigo
  "#a3e635", // lime
  "#f472b6", // rose
  "#38bdf8", // sky
];

// LANE_PALETTE_SIZE と食い違ったら描画側で落ちないよう、足りない分は循環させる。
if (PALETTE.length < LANE_PALETTE_SIZE) {
  for (let i = PALETTE.length; i < LANE_PALETTE_SIZE; i++) {
    PALETTE.push(PALETTE[i % PALETTE.length]);
  }
}

export function laneColor(color: ColorIndex): string {
  return PALETTE[color % PALETTE.length];
}

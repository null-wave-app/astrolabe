import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import type { VirtualItem } from "@tanstack/react-virtual";

import type { GraphRow } from "../../graph/layout";
import { paintGraphCanvas } from "./graphDraw";

export interface GraphCanvasProps {
  rows: GraphRow[];
  virtualItems: VirtualItem[];
  /** スクロールコンテナの scrollTop（react-virtual の scrollOffset）。React の
   * 再レンダーサイクルを経由した「1 フレーム遅れうる」値。実際のスクロール中の
   * 再描画は draw() 経由（下記参照）で行われ、この prop はそれ以外の要因
   * （データ読み込み・リサイズ・列変更等）での再描画にのみ使われる。 */
  scrollOffset: number;
  rowHeightPx: number;
  laneWidthPx: number;
  gutterWidthPx: number;
  /** キャンバスの高さ（= スクロールコンテナの可視ビューポート高さ） */
  viewportHeightPx: number;
  nodeRadiusPx: number;
  /**
   * 先頭に合成 WIP 行を持つ場合の情報。指定時、virtual index 0 は WIP ノードとして
   * 特別描画し、実グラフ行は index-1 に対応する（rows は WIP を含まない layout 行）。
   * headLane は HEAD（先頭コミット）のレーン。WIP からそこへ破線を引く。
   */
  wip?: { headLane: number | null } | null;
}

export interface GraphCanvasHandle {
  /**
   * 直ちに（React の再レンダーを待たずに）再描画する。scroll ハンドラから rAF
   * 経由で呼ばれる想定で、liveScrollOffset を渡すとその値を使う（渡さなければ
   * 直近の scrollOffset prop を使う＝レイアウト変化等での再描画用）。
   */
  draw: (liveScrollOffset?: number) => void;
}

/**
 * コミットグラフの左ガター。@tanstack/react-virtual が返す「今見えている行」だけを
 * 対象に、その行が持つ pre-decomposed segments を描く（設計メモ §3.4）。
 *
 * キャンバス自体はスクロールコンテナの可視ビューポートと同じ大きさに固定し、
 * スクロールに合わせて手動で再描画する（キャンバスをスクロール本体の高さ分
 * 確保すると巨大リポジトリでブラウザの canvas 高さ上限に触れるため、これを避ける）。
 *
 * ── スクロール追従について ──
 * 行 DOM は CSS transform + ブラウザのネイティブスクロールで動くため常に即座に
 * 正しい位置へ来るが、canvas の中身はネイティブスクロールでは動かない（sticky で
 * 上端に固定されているだけ）ので、スクロールのたびに JS で再描画しなければならない。
 * 以前はこれを React state（scrollOffset prop の変化）経由の useEffect にだけ
 * 任せていたため、常に「1 レンダー遅れ」で描画され、行に対して視覚的にラグして
 * 見えた。今は draw() を ref 経由で公開し、呼び出し側（CommitGraphPanel）の
 * scroll ハンドラから rAF 内で直接呼び出すことで、React の再レンダーを待たずに
 * 同じフレーム内で描画できるようにしている。virtualItems・rows 等の「どの行が
 * 見えているか」は引き続き React（rowVirtualizer）が管理する state 由来だが、
 * それは行 DOM 側も同じ state を参照しているため、両者の間でズレ（tearing）は
 * 生じない — 変わるのは「その行をどのオフセットで描くか」だけで、それは常に
 * 呼び出し時点の生の scrollTop を使う。
 *
 * WIP 行対応: wip を渡すと virtual 行が 1 つオフセットする（index 0 = WIP 合成ノード、
 * index k>=1 = rows[k-1]）。WIP ノードは破線のグレー円で描き、HEAD レーンへ破線で繋ぐ。
 * 実際の描画ロジック（座標計算・セグメント種別ごとの描き分け）は graphDraw.ts の
 * paintGraphCanvas に切り出してあり、ここでは canvas 要素のサイズ管理（devicePixelRatio
 * 対応）と「いつ描くか」だけを扱う。
 */
export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  { rows, virtualItems, scrollOffset, rowHeightPx, laneWidthPx, gutterWidthPx, viewportHeightPx, nodeRadiusPx, wip },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // 直近の props を ref に保持しておく。draw() は scroll ハンドラから rAF 経由で
  // React のレンダーサイクルの「外」から同期的に呼ばれうるため、クロージャで
  // 古い render の props を掴んだままにならないよう、常にここから読む。
  const latestRef = useRef({
    rows,
    virtualItems,
    scrollOffset,
    laneWidthPx,
    gutterWidthPx,
    viewportHeightPx,
    nodeRadiusPx,
    wip,
  });
  latestRef.current = {
    rows,
    virtualItems,
    scrollOffset,
    laneWidthPx,
    gutterWidthPx,
    viewportHeightPx,
    nodeRadiusPx,
    wip,
  };

  const draw = useCallback((liveScrollOffset?: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const {
      rows,
      virtualItems,
      scrollOffset,
      laneWidthPx,
      gutterWidthPx,
      viewportHeightPx,
      nodeRadiusPx,
      wip,
    } = latestRef.current;

    const dpr = window.devicePixelRatio || 1;
    const width = gutterWidthPx;
    const height = Math.max(viewportHeightPx, 0);

    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    paintGraphCanvas({
      ctx,
      rows,
      virtualItems,
      scrollOffset: liveScrollOffset ?? scrollOffset,
      laneWidthPx,
      width,
      height,
      nodeRadiusPx,
      wip,
    });
    ctx.restore();
  }, []);

  useImperativeHandle(ref, () => ({ draw }), [draw]);

  // スクロール以外の要因（データ読み込み・列/ガター幅変更・ビューポートリサイズ・
  // WIP 変化等）での再描画は、これまで通り React の prop 変化に乗せる。スクロール
  // 中の描画は CommitGraphPanel の scroll ハンドラが draw() を直接呼ぶ（上記参照）
  // ので、ここでの scrollOffset 変化への反応は「スクロール由来の React 再レンダー
  // が最終的に追いついた時の後追い再描画」に過ぎず、見た目には影響しない。
  useEffect(() => {
    draw();
  }, [draw, rows, virtualItems, scrollOffset, rowHeightPx, laneWidthPx, gutterWidthPx, viewportHeightPx, nodeRadiusPx, wip]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute left-0 top-0 z-10"
      style={{ width: gutterWidthPx, height: viewportHeightPx }}
    />
  );
});

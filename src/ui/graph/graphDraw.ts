import type { VirtualItem } from "@tanstack/react-virtual";

import type { GraphRow } from "../../graph/layout";
import { laneColor } from "./laneColors";

export interface OwnLaneDraw {
  /** ノード中心より上（rowTop→center）を描くか＝上に子がいて繋がる。 */
  top: boolean;
  /** ノード中心より下（center→rowBottom）を描くか＝下に親がいて繋がる。 */
  bottom: boolean;
}

/**
 * ノード自身のレーン縦線を「どの半分」描くか決める純粋関数。
 *
 * エンジンは非 root コミットにだけ自レーンの straight（親への継続）を出す。
 * root（最古）コミットはセグメントを一切持たないため、素朴に「セグメントを描く」
 * だけだと root の上半分（子への接続）が描かれず、孤立した ◯ に見える。
 * また HEAD/最新コミットの下半分（次コミットへの接続）が WIP 特別処理で
 * 落ちるケースもあった。そこで上半分・下半分を独立に判定する:
 *
 * - bottom: 自レーンの straight（fromLane===toLane===row.lane）が存在すれば true。
 *           = 下に親がいる（root は false）。
 * - top:    直上の行に「自レーンへ下端で到達するセグメント（straight/merge の
 *           toLane===row.lane）」があれば true。= 上に子がいて繋がる。
 *           最上位データ行(isTopDataRow)は WIP がある時のみ true（WIP 破線へ接続）。
 *
 * これで root は top のみ描いて子へ接続し、通常の branch tip（上に子がいない）は
 * top を描かず宙ぶらりんの上向き線を出さない。
 */
/**
 * 隣接する行の継ぎ目が浮かないよう、行の縦座標帯（top/center/bottom）をわずかに
 * 外側へ延長して返す純粋関数（バグ#2: fractional --ui-scale でレーン線が途切れる件の修正）。
 *
 * 【根本原因】 以前は各行の rowBottom を `rowTop + rowHeightPx`（呼び出し側が
 * useRemPx で別途計算した「推定」行高さの定数）で毎回再計算していた。
 * react-virtual 側は自分自身が管理する累積オフセット（vi.start）と実際に割り当てた
 * サイズ（vi.size）から次の行の位置を出す。--ui-scale が 1 や 0.5 のような
 * 整数/きれいな小数なら両者は一致するが、0.75 のような値では `ROW_HEIGHT_REM * 16 *
 * 0.75` が浮動小数になり、行を跨いで累積するたびに「vi.start を積み上げた値」と
 * 「rowTop + rowHeightPx で毎回計算し直した値」が 1e-13 オーダーでずれていく。
 * この行の rowBottom（前の行を rowTop+rowHeightPx で計算した値）と次の行の rowTop
 * （vi.start ベース、react-virtual 自身の値）が bit-exact に一致しなくなり、
 * canvas 上でストロークの端点が噛み合わず、アンチエイリアスの効いた 1px 未満の
 * 隙間としてレーン線に見えていた。
 *
 * 【修正】 rowTop/rowSize は必ず virtual item 自身（vi.start - scrollOffset, vi.size）
 * から渡すこと。これで「呼び出し側が独立に再計算した値」というズレの発生源自体を
 * 消せる。そのうえで、それでも残りうるサブピクセルの誤差（dpr 丸め等）を吸収する
 * ため、top/bottom は SEAM_OVERLAP_PX ぶん行境界の外側へ延長する。center（ノード
 * 中心・ベジェの制御点の基準）は一切延長しない＝ノード位置やレーンの形は変えない。
 */
export const SEAM_OVERLAP_PX = 0.5;

export interface RowBand {
  /** 行の上端（ノード中心より上を描く時の起点）。行境界よりわずかに上。 */
  top: number;
  /** ノードの中心 y 座標。延長しない。 */
  center: number;
  /** 行の下端（ノード中心より下を描く時の終点）。行境界よりわずかに下。 */
  bottom: number;
}

export function rowBand(rowTop: number, rowSize: number): RowBand {
  return {
    top: rowTop - SEAM_OVERLAP_PX,
    center: rowTop + rowSize / 2,
    bottom: rowTop + rowSize + SEAM_OVERLAP_PX,
  };
}

export function computeOwnLaneDraw(
  row: GraphRow,
  prevRow: GraphRow | undefined,
  isTopDataRow: boolean,
  hasWip: boolean,
): OwnLaneDraw {
  const bottom = row.segments.some(
    (s) => s.kind === "straight" && s.fromLane === row.lane && s.toLane === row.lane,
  );
  const top = isTopDataRow
    ? hasWip
    : prevRow
      ? prevRow.segments.some(
          (s) => s.toLane === row.lane && (s.kind === "straight" || s.kind === "merge"),
        )
      : false;
  return { top, bottom };
}

/** WIP（未コミット）ノードの見た目。実コミットと区別するため破線+グレー。 */
const WIP_COLOR = "#9ca3af";

export interface PaintGraphCanvasWip {
  headLane: number | null;
}

export interface PaintGraphCanvasParams {
  /** 描画先。呼び出し側で devicePixelRatio ぶんの ctx.scale を既に適用しておくこと
   * （この関数自体は dpr を意識しない・CSS px 単位の座標だけを扱う）。 */
  ctx: CanvasRenderingContext2D;
  rows: GraphRow[];
  virtualItems: VirtualItem[];
  /** 実際の描画に使うスクロールオフセット。React state 経由の値でも、scroll
   * イベントハンドラから直接読んだ生の scrollTop でもよい — この関数は値の
   * 出どころを問わない（scroll-synchronous 再描画を可能にするための設計）。 */
  scrollOffset: number;
  laneWidthPx: number;
  /** キャンバスの CSS px 幅・高さ。 */
  width: number;
  height: number;
  nodeRadiusPx: number;
  /**
   * 先頭に合成 WIP 行を持つ場合の情報。指定時、virtual index 0 は WIP ノードとして
   * 特別描画し、実グラフ行は index-1 に対応する（rows は WIP を含まない layout 行）。
   */
  wip?: PaintGraphCanvasWip | null;
}

/**
 * コミットグラフの左ガター1フレームぶんの描画。CommitGraphPanel の scroll ハンドラ
 * から rAF 経由で直接呼ばれる場合と、GraphCanvas の React エフェクト（レイアウト変化・
 * リサイズ等の非スクロール要因での再描画）から呼ばれる場合の両方から共有される。
 *
 * DOM/React に一切依存せず canvas 2D コンテキストへの副作用のみを持つため、テストでは
 * CanvasRenderingContext2D 相当のモック（メソッド呼び出しを記録するだけのオブジェクト）
 * で検証できる。
 *
 * 各セグメントの描画規約（engine.ts の構築ルールと整合）:
 * - "straight" (fromLane === toLane): その行の TOP → BOTTOM を通しで結ぶ縦線。
 * - "merge": fromLane は必ず row.lane。(row.lane, CENTER) → (toLane, BOTTOM) の曲線。
 * - "branch": toLane は必ず row.lane。(fromLane, TOP) → (row.lane, CENTER) の曲線。
 */
export function paintGraphCanvas({
  ctx,
  rows,
  virtualItems,
  scrollOffset,
  laneWidthPx,
  width,
  height,
  nodeRadiusPx,
  wip,
}: PaintGraphCanvasParams): void {
  const rowOffset = wip ? 1 : 0;
  const strokeWidth = Math.max(1.5, nodeRadiusPx * 0.35);

  ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = "round";

  const laneX = (lane: number) => lane * laneWidthPx + laneWidthPx / 2;

  for (const vi of virtualItems) {
    const rowTop = vi.start - scrollOffset;
    // vi.size（react-virtual 自身がこの行に割り当てた実サイズ）から行の縦座標帯を出す
    // （呼び出し側の推定定数で再計算しない理由は rowBand の doc 参照＝バグ#2）。
    const band = rowBand(rowTop, vi.size);

    // 可視ビューポート外なら完全にスキップ（判定は素の行境界で十分）。
    if (rowTop + vi.size < 0 || rowTop > height) continue;

    // ── WIP 合成ノード（virtual index 0） ──
    if (wip && vi.index === 0) {
      const x = laneX(0);
      if (wip.headLane !== null) {
        ctx.save();
        ctx.strokeStyle = WIP_COLOR;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x, band.center);
        ctx.lineTo(laneX(wip.headLane), band.bottom);
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = WIP_COLOR;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.arc(x, band.center, nodeRadiusPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    const dataIndex = vi.index - rowOffset;
    const row = rows[dataIndex];
    if (!row) continue;

    // ノード自身のレーン縦線の「上半分／下半分」を独立に判定（computeOwnLaneDraw）。
    const prevRow = dataIndex > 0 ? rows[dataIndex - 1] : undefined;
    const ownLane = computeOwnLaneDraw(row, prevRow, dataIndex === 0, Boolean(wip));

    for (const seg of row.segments) {
      // ノード自身のレーンの straight は下の「halves」で描くのでここではスキップ。
      const isOwnLaneStraight =
        seg.kind === "straight" && seg.fromLane === row.lane && seg.toLane === row.lane;
      if (isOwnLaneStraight) continue;

      ctx.strokeStyle = laneColor(seg.color);
      const fromX = laneX(seg.fromLane);
      const toX = laneX(seg.toLane);

      ctx.beginPath();
      if (seg.kind === "straight") {
        ctx.moveTo(fromX, band.top);
        ctx.lineTo(toX, band.bottom);
      } else if (seg.kind === "merge") {
        ctx.moveTo(fromX, band.center);
        ctx.bezierCurveTo(fromX, band.bottom, toX, band.center, toX, band.bottom);
      } else {
        ctx.moveTo(fromX, band.top);
        ctx.bezierCurveTo(fromX, band.center, toX, band.top, toX, band.center);
      }
      ctx.stroke();
    }

    // ノード自身のレーン縦線を上半分・下半分に分けて描く。
    {
      const x = laneX(row.lane);
      ctx.strokeStyle = laneColor(row.color);
      if (ownLane.top) {
        ctx.beginPath();
        ctx.moveTo(x, band.top);
        ctx.lineTo(x, band.center);
        ctx.stroke();
      }
      if (ownLane.bottom) {
        ctx.beginPath();
        ctx.moveTo(x, band.center);
        ctx.lineTo(x, band.bottom);
        ctx.stroke();
      }
    }

    // ノードの点（中心は延長しないので位置は変わらない）。
    ctx.fillStyle = laneColor(row.color);
    ctx.beginPath();
    ctx.arc(laneX(row.lane), band.center, nodeRadiusPx, 0, Math.PI * 2);
    ctx.fill();
  }
}

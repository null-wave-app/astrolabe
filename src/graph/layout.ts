import type { CommitId } from "../domain/types";

// コミットグラフのレイアウト計算（設計メモ §3）。★体験の核。
//
// 2層分離の「データ層」の契約。計算は整数演算で軽く、仮想化しない（全行ぶん一括）。
// 描画層（canvas）は GraphLayout.rows の可視レンジだけ読んで描く。
// 肝：エッジは「行ごとのセグメント」に分解済み → 各行が自己完結 → 普通の windowed list になる。

export interface GraphNode {
  id: CommitId;
  /** topo/date 順で上（新）→下（旧）に並んだ前提。親 id */
  parents: CommitId[];
}

export type LaneIndex = number;
/** レーン色はインデックス。パレットは描画層が持つ */
export type ColorIndex = number;

export type SegmentKind =
  | "straight" // レーン継続 / passthrough（fromLane === toLane）
  | "merge" // このコミットから追加親レーンへ分岐
  | "branch"; // 子レーンからこのコミット(myLane)へ収束

export interface EdgeSegment {
  fromLane: LaneIndex;
  toLane: LaneIndex;
  kind: SegmentKind;
  color: ColorIndex;
}

export interface GraphRow {
  index: number;
  commit: CommitId;
  /** ノードが乗るレーン（列） */
  lane: LaneIndex;
  color: ColorIndex;
  /** この行に描くべきセグメントのみ（他行のぶんは描かない＝仮想化可能）*/
  segments: EdgeSegment[];
}

export interface GraphLayout {
  rows: GraphRow[];
  /** 同時に開いたレーンの最大数 → ガター幅を決める（設計メモ §3.2）*/
  laneCount: number;
}

export interface GraphLayoutEngine {
  /** 全ノードのレイアウトを一括計算 */
  compute(nodes: GraphNode[]): GraphLayout;
  /**
   * ページングの追加ロード時、末尾に nodes を継ぎ足して増分計算。
   * activeLanes の末尾状態を引き継ぐ。未実装なら compute で全再計算でも可。
   */
  extend?(prev: GraphLayout, moreNodes: GraphNode[]): GraphLayout;
}

import type { CommitId } from "../domain/types";
import type {
  ColorIndex,
  EdgeSegment,
  GraphLayout,
  GraphLayoutEngine,
  GraphNode,
  GraphRow,
  LaneIndex,
} from "./layout";

// スイムレーン方式のグラフレイアウト実装（設計メモ §3.4 / ARCHITECTURE.md §5）。
//
// 入力 nodes は topo/date 順で上(新)→下(旧)。各レーンは「次に来てほしい commit id」
// (expected) を持つ。子から見て「この親はまだ出てきていない」を表す予約。
//
// 計算量: 行数 N、各行での走査はその時点のアクティブレーン数 L に比例するため
// 全体で O(N * L)。L は分岐の同時実行数（通常は一桁〜十数程度）で頭打ちになるので、
// 実務上はほぼ O(N) とみなせる。レーン確保/解放も O(L)（空きスロット線形探索）。
// リポジトリ次第で L が大きくなるケースを気にするなら空きスロットを優先度付きキュー
// （min-heap）にすれば O(log L) にできるが、MVP では線形探索で十分。

/** レーンが「次にこの id を待っている」状態。null はレーン未使用（空きスロット）。 */
type LaneSlot = { expected: CommitId; color: ColorIndex } | null;

/** 描画パレットのサイズ。実際の色は描画層がこのインデックスから決める。 */
export const LANE_PALETTE_SIZE = 12;

/** ColorIndex の割り当て/回収。同時にアクティブな色をできるだけ重複させない。 */
class ColorAllocator {
  private used = new Set<ColorIndex>();
  private cursor = 0;

  alloc(): ColorIndex {
    for (let i = 0; i < LANE_PALETTE_SIZE; i++) {
      const c = (this.cursor + i) % LANE_PALETTE_SIZE;
      if (!this.used.has(c)) {
        this.cursor = (c + 1) % LANE_PALETTE_SIZE;
        this.used.add(c);
        return c;
      }
    }
    // パレットを使い切っている（同時レーン数 > パレットサイズ）。
    // 色の取り違えは許容し、ラウンドロビンで再利用する。
    const c = this.cursor % LANE_PALETTE_SIZE;
    this.cursor = (c + 1) % LANE_PALETTE_SIZE;
    return c;
  }

  free(color: ColorIndex): void {
    this.used.delete(color);
  }
}

export class SwimlaneLayoutEngine implements GraphLayoutEngine {
  // ── extend() 用の内部状態 ──────────────────────────────────
  // GraphRow は親 id を保持しないため（設計上、行は自己完結の描画データのみ）、
  // extend() を正しく継続するには「どのレーンが何を待っているか」をエンジン
  // インスタンス自身が記憶しておく必要がある。compute()/extend() の呼び出し
  // ごとに更新し、直前に自分が返した GraphLayout と一致する場合のみ厳密な
  // 増分計算を行う（＝真の incremental）。
  //
  // prev が別のインスタンスで作られたレイアウトだったり、行数が食い違って
  // いる場合（＝このインスタンスの記憶と prev の系譜が繋がらない）は、
  // レーン状態を空にリセットして moreNodes だけを新規レーンとして処理する
  // fallback にする。クラッシュはしないが、境界をまたぐレーンの連続性は
  // 失われる。真に正しい全再計算には元の nodes 全体が必要（GraphLayout には
  // 含まれない）ため、これが実用上の妥協点。
  private lanes: LaneSlot[] = [];
  private colors = new ColorAllocator();
  private maxLanes = 0;
  private producedRowCount = 0;

  compute(nodes: GraphNode[]): GraphLayout {
    this.lanes = [];
    this.colors = new ColorAllocator();
    this.maxLanes = 0;

    const rows = this.processNodes(nodes, 0);

    this.producedRowCount = rows.length;
    return { rows, laneCount: this.maxLanes };
  }

  extend(prev: GraphLayout, moreNodes: GraphNode[]): GraphLayout {
    if (prev.rows.length !== this.producedRowCount) {
      // このインスタンスが最後に作った層と prev が繋がらない。
      // 安全側に倒し、レーン状態をリセットして続きを新規計算する。
      this.lanes = [];
      this.colors = new ColorAllocator();
      this.maxLanes = 0;
    }

    const newRows = this.processNodes(moreNodes, prev.rows.length);

    this.producedRowCount = prev.rows.length + newRows.length;
    return {
      rows: prev.rows.concat(newRows),
      laneCount: Math.max(prev.laneCount, this.maxLanes),
    };
  }

  // ── 内部実装 ───────────────────────────────────────────────

  private allocateLaneIndex(): LaneIndex {
    const idx = this.lanes.findIndex((l) => l === null);
    if (idx !== -1) return idx;
    this.lanes.push(null);
    return this.lanes.length - 1;
  }

  /** レーンを解放する。色をプールに返し、末尾の空きは配列から詰める。 */
  private freeLane(idx: LaneIndex): void {
    const slot = this.lanes[idx];
    if (slot) this.colors.free(slot.color);
    this.lanes[idx] = null;
    while (this.lanes.length > 0 && this.lanes[this.lanes.length - 1] === null) {
      this.lanes.pop();
    }
  }

  private processNodes(nodes: GraphNode[], rowOffset: number): GraphRow[] {
    const rows: GraphRow[] = [];
    for (let i = 0; i < nodes.length; i++) {
      rows.push(this.processNode(nodes[i], rowOffset + i));
    }
    return rows;
  }

  private processNode(node: GraphNode, index: number): GraphRow {
    const { id, parents } = node;
    const segments: EdgeSegment[] = [];

    // 1. このコミットを待っているレーンを探す。
    const matches: LaneIndex[] = [];
    for (let i = 0; i < this.lanes.length; i++) {
      const slot = this.lanes[i];
      if (slot !== null && slot.expected === id) matches.push(i);
    }

    let myLane: LaneIndex;
    let color: ColorIndex;

    if (matches.length > 0) {
      myLane = matches[0];
      color = this.lanes[myLane]!.color;
    } else {
      // 誰も待っていない = 可視範囲内に子がない branch tip。新規レーンを割る。
      myLane = this.allocateLaneIndex();
      color = this.colors.alloc();
      this.lanes[myLane] = { expected: id, color };
    }

    // このコミットに触れるレーン一式（後で passthrough から除外するため）。
    const touched = new Set<LaneIndex>(matches);
    touched.add(myLane);

    // 2. 追加の親（マージ）ぶんレーンを割る。第一親は myLane を継続。
    const isRoot = parents.length === 0;
    if (!isRoot) {
      this.lanes[myLane] = { expected: parents[0], color };
      for (let p = 1; p < parents.length; p++) {
        const newLane = this.allocateLaneIndex();
        const newColor = this.colors.alloc();
        this.lanes[newLane] = { expected: parents[p], color: newColor };
        touched.add(newLane);
        segments.push({ fromLane: myLane, toLane: newLane, kind: "merge", color: newColor });
      }
    }

    // この行で同時にアクティブなレーン数（収束元・myLane・新規マージレーン・
    // 素通りレーンすべて）を数えて laneCount の最大値を更新する。
    // touched に入っているレーンはこの後 free されるものも含め「この行では
    // 存在した」とみなす。
    let activeThisRow = touched.size;
    for (let i = 0; i < this.lanes.length; i++) {
      if (!touched.has(i) && this.lanes[i] !== null) activeThisRow++;
    }
    this.maxLanes = Math.max(this.maxLanes, activeThisRow);

    // 3. 収束（このコミットを待っていた他のレーン）を myLane に合流させる。
    //    合流するレーンの色はそのレーンが辿ってきた色を保つ（連続性のため
    //    myLane の色ではなく j 自身の色を使う）。
    for (let k = 1; k < matches.length; k++) {
      const j = matches[k];
      const jColor = this.lanes[j]!.color;
      segments.push({ fromLane: j, toLane: myLane, kind: "branch", color: jColor });
      this.freeLane(j);
    }

    // myLane 自身の続き（straight）。ルート commit（親なし）はここで終端。
    if (isRoot) {
      this.freeLane(myLane);
    } else {
      segments.push({ fromLane: myLane, toLane: myLane, kind: "straight", color });
    }

    // 4. それ以外のアクティブなレーンはこの行を素通りする。
    for (let i = 0; i < this.lanes.length; i++) {
      if (touched.has(i)) continue;
      const slot = this.lanes[i];
      if (slot === null) continue;
      segments.push({ fromLane: i, toLane: i, kind: "straight", color: slot.color });
    }

    return { index, commit: id, lane: myLane, color, segments };
  }
}

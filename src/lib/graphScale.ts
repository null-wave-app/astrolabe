/**
 * コミットグラフ（Tree）の密度設定。
 *
 * uiScale.ts / stagingOrder.ts と同じ形（pure / framework-agnostic、
 * localStorage 永続化）。CommitGraphPanel.tsx / SettingsModal.tsx は
 * 別コンポーネントで store を介さない方針のため、setGraphScale() の
 * たびに window へ CHANGE_EVENT を発火し、useGraphScale() で購読する
 * （stagingOrder.ts と同じカスタムイベント同期パターン）。
 *
 * このスケールが乗算する対象は「レーン幅」と「ノード半径」のみ
 * （CommitGraphPanel.tsx の LANE_WIDTH_REM / NODE_RADIUS_REM に掛ける）。
 * ユーザーが求めているのは「細いレーン + 小さいノード」の見た目調整であり、
 * 行の高さ（ROW_HEIGHT_REM）はテキスト行の可読性に直結するため、意図的に
 * このスケールの対象外にしている（常に等倍）。WebView の倍率とは独立した、グラフ描画だけの密度調整。
 */
import { useEffect, useState } from "react";

const STORAGE_KEY = "gitgui.graphScale";
const DEFAULT_SCALE = 1;
const MIN_SCALE = 0.6;
const MAX_SCALE = 1.4;
const CHANGE_EVENT = "gitgui:graph-scale-changed";

function clamp(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_SCALE;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, n));
}

/** 現在の設定値を読む（未設定/不正値ならデフォルトの 1.0）。 */
export function getGraphScale(): number {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) {
      const parsed = Number.parseFloat(stored);
      if (Number.isFinite(parsed)) return clamp(parsed);
    }
  }
  return DEFAULT_SCALE;
}

/**
 * 設定値を localStorage に永続化し、購読中の React コンポーネント
 * （useGraphScale）へ変更を通知する。戻り値はクランプ後の値。
 */
export function setGraphScale(n: number): number {
  const clamped = clamp(n);
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, String(clamped));
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<number>(CHANGE_EVENT, { detail: clamped }));
  }
  return clamped;
}

/**
 * React フック: 現在のグラフ密度設定を購読する。他のコンポーネント
 * （設定モーダルなど）が setGraphScale() を呼ぶと CHANGE_EVENT 経由で
 * 自動的に再レンダーされる（store を介さない軽量なクロスコンポーネント同期）。
 */
export function useGraphScale(): number {
  const [scale, setScale] = useState<number>(() => getGraphScale());

  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      setScale(Number.isFinite(detail) ? clamp(detail) : getGraphScale());
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, []);

  return scale;
}

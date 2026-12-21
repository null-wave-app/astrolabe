/**
 * ステージングビューの Unstaged / Staged 表示順設定。
 *
 * uiScale.ts / repoTabsPosition.ts と同じ形（pure / framework-agnostic）で
 * localStorage に永続化する。StagingView.tsx（表示側）と SettingsModal.tsx
 * （設定側）は別コンポーネントで、この設定は Zustand store（store/app.ts）を
 * 経由しない方針のため、setStagingOrder() が呼ばれるたびに window へ
 * "gitgui:staging-order-changed" カスタムイベントを発火して両者を同期させる。
 * React 側は useStagingOrder() フックでこれを購読すればよい。
 */
import { useEffect, useState } from "react";

export type StagingOrder = "unstagedFirst" | "stagedFirst";

const STORAGE_KEY = "gitgui.stagingOrder";
const DEFAULT_ORDER: StagingOrder = "unstagedFirst";
const CHANGE_EVENT = "gitgui:staging-order-changed";

function isValid(v: unknown): v is StagingOrder {
  return v === "unstagedFirst" || v === "stagedFirst";
}

/** 現在の設定値を読む（未設定ならデフォルトの "unstagedFirst"）。 */
export function getStagingOrder(): StagingOrder {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isValid(stored)) return stored;
  }
  return DEFAULT_ORDER;
}

/**
 * 設定値を localStorage に永続化し、購読中の React コンポーネント
 * （useStagingOrder）へ変更を通知する。
 */
export function setStagingOrder(order: StagingOrder): StagingOrder {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, order);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<StagingOrder>(CHANGE_EVENT, { detail: order }));
  }
  return order;
}

/**
 * React フック: 現在の表示順設定を購読する。他のコンポーネント（設定モーダル
 * など）が setStagingOrder() を呼ぶと CHANGE_EVENT 経由で自動的に再レンダー
 * される。store を介さない軽量なクロスコンポーネント同期。
 */
export function useStagingOrder(): StagingOrder {
  const [order, setOrder] = useState<StagingOrder>(() => getStagingOrder());

  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<StagingOrder>).detail;
      setOrder(isValid(detail) ? detail : getStagingOrder());
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, []);

  return order;
}

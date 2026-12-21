import { useEffect, useState } from "react";

/**
 * value の変更を delayMs だけ遅らせて反映する汎用フック。
 * コミット検索モーダルのテキスト入力から、1 文字打つたびに useLogQuery を再フェッチ
 * させない（デバウンス）ために使う。
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

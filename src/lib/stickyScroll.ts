import { useEffect, useRef } from "react";

const DEFAULT_THRESHOLD = 32;

/**
 * ログ/ターミナル出力向けの「ユーザーが一番下にいる時だけ追従する」オートスクロール。
 *
 * 素朴な `el.scrollTop = el.scrollHeight` を毎回の追記で無条件に行うと、ユーザーが
 * 過去のログを読むために上へスクロールした瞬間に、次の追記で強制的に最下部へ
 * 引き戻されてしまう（読んでいる内容が消し飛ぶ）。これを避けるため、直近の
 * スクロール位置が最下部付近（`threshold` px 以内）だった場合のみ、内容追加時に
 * 再度最下部へスクロールする。
 *
 * 使い方:
 * ```tsx
 * const { ref, onScroll } = useStickToBottom(logLines);
 * <div ref={ref} onScroll={onScroll}>...</div>
 * ```
 * `dep` は「内容が増えたら再評価する」ためのトリガー（配列そのもの/その length 等）。
 *
 * 実装メモ: `stickRef` は onScroll イベント（ユーザー操作 or 後述の programmatic scroll）
 * でのみ更新する。内容が追加されて `scrollHeight` が伸びるだけでは scroll イベントは
 * 発火しない（`scrollTop` 自体は変わらないため）ので、直前のユーザー操作由来の
 * 「最下部にいたか」を正しく保持できる。
 */
export function useStickToBottom<T extends HTMLElement = HTMLDivElement>(
  dep: unknown,
  threshold: number = DEFAULT_THRESHOLD,
) {
  const ref = useRef<T | null>(null);
  const stickRef = useRef(true);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = distance <= threshold;
  };

  /** 強制的に最下部へ送り、以後の追従状態も「最下部にいる」に戻す（例: セッション切替時）。 */
  const scrollToBottom = () => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
    stickRef.current = true;
  };

  useEffect(() => {
    if (stickRef.current) {
      const el = ref.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
    // dep が変わる（＝内容が増える）たびに、直前まで最下部にいた場合のみ追従する。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dep]);

  return { ref, onScroll, scrollToBottom };
}

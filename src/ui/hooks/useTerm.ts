import { useCallback, useMemo } from "react";

import { resolveTerm, type ResolvedTerm } from "../../lib/terms";
import { useAppStore } from "../../store/app";

/**
 * 用語エンジン（lib/terms.ts）を store（termLevel/termCustomBase/termCustom）に
 * つないだフック。t(id) が現在の表示設定に応じた { label, description } を返す。
 * t 自体は useMemo で安定させてあるので、呼び出し側の useCallback の依存に
 * そのまま積める（CommitGraphPanel の buildCommitMenuItems 等）。
 */
export function useTerm(): { t: (id: string) => ResolvedTerm } {
  const level = useAppStore((s) => s.termLevel);
  const customBase = useAppStore((s) => s.termCustomBase);
  const custom = useAppStore((s) => s.termCustom);

  const t = useCallback(
    (id: string) => resolveTerm(id, { level, customBase, custom }),
    [level, customBase, custom],
  );

  return useMemo(() => ({ t }), [t]);
}

/** 便利フック: label だけが要る場合（例: ボタンの短いラベル）。 */
export function useTermLabel(id: string): string {
  const { t } = useTerm();
  return t(id).label;
}

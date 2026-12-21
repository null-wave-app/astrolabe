import { tr } from "../../lib/i18n";
import { useId, useState } from "react";

/**
 * 折りたたみ可能な検索ボックス（検索フィールド + 除外フィールド + 任意の正規表現トグル）。
 *
 * 既定は「折りたたみ」状態で、先頭の ▶ ディスクロージャと検索フィールドだけを見せる:
 *     ▶ [ 検索…      ]
 * ▶ をクリックすると ▼ に変わって展開し、下に除外フィールド（＋ regex 有効時は
 * 「正規表現」トグル）が現れる:
 *     ▼ [ 検索…      ]
 *       [ 除外…      ]
 *       □ 正規表現
 *
 * 除外/正規表現は折りたたみ中は隠れるため、「隠れたフィルタが効いていること」を忘れないよう、
 * 除外が入っている or 正規表現が ON のときは ▶ に小さなドット（バッジ）を出して知らせる。
 *
 * 展開/折りたたみの状態はこのコンポーネントが内部で持つ（既定=折りたたみ）。値そのもの
 * （query / exclude / regex）は親が制御する（controlled）。regex 関連の props を渡さなければ
 * 正規表現トグルは出ない（例: ステージングの絞り込みは除外のみで regex なし）。
 *
 * daisyUI の `input input-xs` / ghost ボタンで、アプリ既存の入力欄の見た目に合わせる。
 * Monaco・Tauri 非依存の純 UI コンポーネント。
 */
export interface SearchWithExcludeProps {
  /** 検索クエリ（controlled）。 */
  query: string;
  onQueryChange: (value: string) => void;
  /** 除外クエリ（controlled）。 */
  exclude: string;
  onExcludeChange: (value: string) => void;
  /**
   * 正規表現トグルの値。onRegexChange と両方渡したときだけトグルを表示する
   * （どちらか欠けると正規表現 UI は出ない）。
   */
  regex?: boolean;
  onRegexChange?: (value: boolean) => void;
  /** 検索フィールドの placeholder（既定: 検索…）。 */
  placeholder?: string;
  /** 除外フィールドの placeholder（既定: 除外…）。 */
  excludePlaceholder?: string;
  /** 検索フィールドの ref（クイックオープンのフォーカス制御などで使う）。 */
  inputRef?: React.Ref<HTMLInputElement>;
  /** 検索フィールドの keydown（矢印/Enter/Esc のキーボードナビ用）。 */
  onQueryKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  /** 外側コンテナに足すクラス。 */
  className?: string;
  /** aria-label（検索フィールド）。 */
  ariaLabel?: string;
}

export function SearchWithExclude({
  query,
  onQueryChange,
  exclude,
  onExcludeChange,
  regex,
  onRegexChange,
  placeholder = tr("searchWithExclude.search"),
  excludePlaceholder = tr("searchWithExclude.exclude"),
  inputRef,
  onQueryKeyDown,
  className,
  ariaLabel = tr("searchWithExclude.search2"),
}: SearchWithExcludeProps) {
  const [expanded, setExpanded] = useState(false);
  const excludeId = useId();
  // 正規表現トグルは値とハンドラの両方が渡ってきたときだけ有効。
  const regexEnabled = typeof onRegexChange === "function" && typeof regex === "boolean";

  // 折りたたみ中でも「隠れたフィルタが効いている」ことを示すドット。除外に文字が入っている
  // か、正規表現が ON のときに ▶ の右上へ小さく出す。
  const hasHiddenFilter = exclude.trim() !== "" || (regexEnabled && regex === true);

  return (
    <div className={`flex flex-col gap-1 ${className ?? ""}`}>
      <div className="flex items-center gap-1">
        {/* ▶/▼ ディスクロージャ。クリックで除外/正規表現の行を開閉する。 */}
        <button
          type="button"
          className="relative shrink-0 px-0.5 font-mono text-[0.7rem] leading-none opacity-60 hover:opacity-100"
          aria-expanded={expanded}
          aria-controls={excludeId}
          title={expanded ? tr("searchWithExclude.hideExclusionsAndRegex") : tr("searchWithExclude.showExclusionsRegularExpressions")}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "▼" : "▶"}
          {/* 折りたたみ中に隠れフィルタが効いていることを示すドット。 */}
          {!expanded && hasHiddenFilter && (
            <span
              className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-primary"
              aria-label={tr("searchWithExclude.exclusionsRegexEnabled")}
              title={tr("searchWithExclude.exclusionsOrRegexEnabled")}
            />
          )}
        </button>
        <input
          ref={inputRef}
          type="text"
          className="input input-xs input-bordered h-5 min-h-0 flex-1 px-1.5 text-[0.7rem]"
          placeholder={placeholder}
          aria-label={ariaLabel}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={onQueryKeyDown}
        />
      </div>

      {expanded && (
        <div id={excludeId} className="flex flex-col gap-1 pl-[1.35rem]">
          <input
            type="text"
            className="input input-xs input-bordered h-5 min-h-0 w-full px-1.5 text-[0.7rem]"
            placeholder={excludePlaceholder}
            aria-label={tr("searchWithExclude.exclude2")}
            value={exclude}
            onChange={(e) => onExcludeChange(e.target.value)}
          />
          {regexEnabled && (
            <label className="flex items-center gap-1 text-[0.65rem] opacity-80">
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={regex}
                onChange={(e) => onRegexChange?.(e.target.checked)}
              />
              {tr("quickOpenPalette.regularExpression")}
            </label>
          )}
        </div>
      )}
    </div>
  );
}

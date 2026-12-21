import { tr } from "../../lib/i18n";
import { useId, useMemo } from "react";

import { useAppStore } from "../../store/app";
import { listMonacoLanguages } from "../../surfaces/MonacoDiffSurface";

/**
 * 構文ピッカーを UI に出すか。**現在 false（非表示）**。
 *
 * 理由: 手で言語を指定しても auto（拡張子判定）と見た目がほぼ変わらないため、
 * 選ぶ意味が伝わらなかった。Monaco 標準の色付けは Monarch（軽量トークナイザ）で、
 * キーワード・文字列・コメント・数値までしか色を付けない。関数名や変数名が白いままなのは
 * **セマンティックハイライトが動いていない**からで、これは VS Code だと TS 言語サーバ
 * （tsserver）由来。monaco-editor 単体には既定で入らないので、言語を切り替えても
 * 識別子の色は増えない＝ピッカーの効果が見えない、という筋。
 *
 * 唯一まだ価値があるのは「拡張子から言語を当てられないファイル」を手動で指定する場合
 * （例: Unity の .prefab を yaml として見る）。必要になったらこのフラグを true に戻せば
 * 両方の呼び出し箇所に復活する。
 */
export const SHOW_LANGUAGE_PICKER = false;

/**
 * 構文ハイライト言語オーバーライドの Combobox（input + datalist）。差分ツールバーと
 * 閲覧ファイルビューで共用する。store の `diffLanguage` を読み書きする。
 * 空文字 = auto（拡張子から判定）。placeholder で "auto" を示すので、全消ししても
 * "auto" のリテラルが割り込まず自由に編集できる。候補は Monaco 登録の全言語。
 */
export function LanguagePicker() {
  const diffLanguage = useAppStore((s) => s.diffLanguage);
  const setDiffLanguage = useAppStore((s) => s.setDiffLanguage);
  const options = useMemo(() => listMonacoLanguages(), []);
  const listId = useId();
  return (
    <>
      <input
        list={listId}
        value={diffLanguage}
        placeholder="auto"
        aria-label={tr("languagePicker.syntaxHighlightingLanguage")}
        title={tr("languagePicker.syntaxHighlightingLanguageBlankAutoDetect")}
        className="input input-xs w-24 shrink-0 border border-base-300"
        onChange={(e) => setDiffLanguage(e.target.value)}
      />
      <datalist id={listId}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </datalist>
    </>
  );
}

/** store の diffLanguage を Monaco の languageId に解決する。空 or "auto" は undefined（＝拡張子判定）。 */
export function resolveOverrideLanguage(diffLanguage: string): string | undefined {
  const t = diffLanguage.trim();
  return t === "" || t === "auto" ? undefined : t;
}

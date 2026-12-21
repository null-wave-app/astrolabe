import { tr } from "./i18n";
/** コンフリクト解決 Undo の表示用ヘルパー（純粋関数・テスト対象）。 */

/** 「戻せる操作」の各エントリの説明文を組み立てる。
 * 例: `["text.txt"]`, `"feature/x"` → "text.txt を feature/x で解決"
 *     3 パス, `"両方"`               → "3ファイルを 両方 で解決"
 * choiceLabel は解決の選択（ours ブランチ名 / theirs ブランチ名 / "両方"）。 */
export function conflictResolutionDescription(paths: string[], choiceLabel: string): string {
  const fileLabel = paths.length === 1 ? paths[0] : tr("conflictUndo.files", paths.length);
  return tr("conflictUndo.resolveWith", fileLabel, choiceLabel);
}

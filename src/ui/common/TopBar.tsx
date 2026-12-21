import { RepoTabBar } from "./RepoTabBar";

/**
 * リポジトリタブの水平ストリップ（repoTabsPosition === "top" のときだけ表示）。
 * カスタムタイトルバー（TitleBar）の直下、1 段のスリムなバー。
 * ⚙ 設定は TitleBar 側に移動済み。Git 操作 / 表示ブランチ フィルタはグラフ直上の
 * ツールバー（CommitGraphPanel）へ。テーマ / UI スケール / レイアウト初期化 は設定モーダルへ。
 */
export function TopBar() {
  // タブに高さを合わせて上部の余白を詰める（固定 h-9 + items-end だとタブより背が高く
  // 上に隙間ができていた）。ここは高さを指定せずタブ内容にフィットさせる。
  return (
    <div className="flex shrink-0 items-end overflow-hidden border-b border-base-300 bg-base-200 px-2">
      <div className="min-w-0 flex-1">
        <RepoTabBar orientation="top" />
      </div>
    </div>
  );
}

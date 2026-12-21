import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";

import type { Commit } from "../../domain/types";
import { useAppStore } from "../../store/app";
import { formatCommitDateTime, shortId } from "../../lib/commit";
import {
  COMMIT_INFO_FIELD_LABELS,
  COMMIT_INFO_FIELD_ORDER,
  getCommitInfoFields,
  toggleCommitInfoField,
  type CommitInfoFields,
} from "../../lib/commitInfoDisplay";

/** 右クリックメニューの画面上の位置。 */
interface MenuPos {
  x: number;
  y: number;
}

/**
 * commit 選択時、変更ファイル一覧の上に出す「コミット情報」パネル（SourceTree/GitKraken 風）。
 * 右クリックで表示項目（hash/親/作者/日時/コミッター/メッセージ）をトグルできる。
 * トグル状態は `lib/commitInfoDisplay.ts` 経由で localStorage に永続化（store/app.ts には置かない）。
 */
export function CommitInfoPanel({ commit }: { commit: Commit }) {
  const [fields, setFields] = useState<CommitInfoFields>(() => getCommitInfoFields());
  const [menu, setMenu] = useState<MenuPos | null>(null);
  // グラフで検索/スクロールしてこのコミットから離れた後（フィルタをクリアした後も含む）に、
  // 選択中のコミットまでグラフを引き戻すジャンプボタン用。revealCommit は選択を設定しつつ
  // graphRevealNonce を進め、グラフ側の reveal エフェクトが対象まで page-in + スクロールする。
  const revealCommit = useAppStore((s) => s.revealCommit);

  // 他コンポーネントや別ウィンドウでトグルを変えた場合にも追従（同一タブ内は state 更新で
  // 即時反映されるが、念のため mount 時に最新値を読み直す）。
  useEffect(() => {
    setFields(getCommitInfoFields());
  }, [commit.id]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu]);

  const toggle = (field: keyof CommitInfoFields) => {
    setFields(toggleCommitInfoField(field));
  };

  const message = [commit.summary, commit.body].filter((s) => s.length > 0).join("\n\n");

  const row = (label: string, value: React.ReactNode, key: string) => (
    <div key={key} className="flex gap-2 px-2 py-0.5 text-xs leading-5">
      <span className="w-16 shrink-0 opacity-60">{label}</span>
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">{value}</span>
    </div>
  );

  const anyShown = COMMIT_INFO_FIELD_ORDER.some((f) => fields[f]);

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto border-b border-base-300 bg-base-200/60 py-1"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {/* このコミットをグラフ上で見つけ直すジャンプボタン。検索でスクロールした後や
          フィルタをクリアした後でも、選択は保持されるのでここから常にグラフへ戻れる。 */}
      <div className="flex items-center justify-end px-2 pb-1">
        <button
          type="button"
          className="btn btn-xs btn-ghost gap-1 border border-base-300"
          title={tr("commitInfoPanel.showThisCommitInTheGraph")}
          aria-label={tr("commitInfoPanel.showThisCommitInTheGraph")}
          onClick={() => revealCommit(commit.id)}
        >
          <span aria-hidden="true">🎯</span> {tr("commitInfoPanel.showInGraph")}
        </button>
      </div>

      {!anyShown && (
        <p className="px-2 py-0.5 text-xs opacity-50">
          {tr("commitInfoPanel.noItemsToDisplayRightClick")}
        </p>
      )}

      {fields.hash &&
        row(
          "hash",
          <span className="font-mono">
            {commit.id} <span className="opacity-60">[{shortId(commit.id)}]</span>
          </span>,
          "hash",
        )}

      {fields.parents &&
        row(
          tr("commitInfoPanel.parent"),
          commit.parents.length > 0 ? (
            <span className="font-mono">{commit.parents.map((p) => shortId(p)).join(", ")}</span>
          ) : (
            <span className="opacity-60">{tr("commitInfoPanel.rootCommit")}</span>
          ),
          "parents",
        )}

      {fields.author &&
        // TODO gravatar: 作者アバターは email の gravatar hash から取れるが、ネットワーク
        // アクセスが要るためここでは未実装（オフライン優先の設計方針に合わせて後回し）。
        row(tr("commitInfoDisplay.author"), `${commit.author.name} <${commit.author.email}>`, "author")}

      {fields.date && row(tr("commitInfoDisplay.dateAndTime"), formatCommitDateTime(commit.author), "date")}

      {fields.committer &&
        row(tr("commitInfoDisplay.committer"), `${commit.committer.name} <${commit.committer.email}>`, "committer")}

      {fields.message &&
        row(
          tr("commitInfoDisplay.message"),
          <span className="whitespace-pre-wrap break-words">{message || tr("commitInfoPanel.noMessage")}</span>,
          "message",
        )}

      {menu && (
        <ul
          className="menu menu-xs fixed z-50 w-44 rounded-md border border-base-300 bg-base-100 p-1 shadow-lg"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <li className="menu-title text-[0.6rem]">{tr("commitInfoPanel.displayItems")}</li>
          {COMMIT_INFO_FIELD_ORDER.map((field) => (
            <li key={field}>
              <label className="flex cursor-pointer items-center gap-2 px-2 py-1 text-xs">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={fields[field]}
                  onChange={() => toggle(field)}
                />
                {COMMIT_INFO_FIELD_LABELS[field]}
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

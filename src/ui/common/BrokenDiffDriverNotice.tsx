import { tr } from "../../lib/i18n";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAppStore } from "../../store/app";
import { workspace } from "../../services";

/**
 * git config に残る壊れた外部 diff/textconv ドライバ設定（例: git-xl を部分アンインストール
 * した後の `diff.xl.command=git-xl-diff.exe` 残骸）を検出して知らせる、非ブロッキングの警告。
 *
 * アプリ自体の diff 表示は `--no-ext-diff` で常に自前描画するためこの設定の影響を受けない
 * （GitCli::diff_base_args 参照）。しかし git config はリポジトリ/ユーザーに残ったままなので、
 * ユーザーがターミナルで素の `git diff` を叩くと壊れたドライバのせいで失敗する。それに気づいて
 * `git config --unset` できるよう、GitErrorBanner の直下にこの notice を出す。
 *
 * GitErrorBanner（alert-error）とは異なり alert-warning にして「アプリの操作は止めない」ことを
 * 示す。× で閉じると、このセッション中は同じリポジトリでは再表示しない
 * （`dismissedRepos` はこのコンポーネントのローカル state。App.tsx にマウントされたまま
 * アンマウントされないので、リポジトリ切り替えを跨いで保持される）。別リポジトリに
 * 切り替えて、そちらにも壊れたドライバがあれば改めて表示される。
 */
export function BrokenDiffDriverNotice() {
  const repoPath = useAppStore((s) => s.repoPath);
  const [dismissedRepos, setDismissedRepos] = useState<Set<string>>(new Set());

  const query = useQuery({
    queryKey: ["brokenDiffDrivers", repoPath],
    queryFn: () => workspace.brokenDiffDrivers(),
    enabled: repoPath !== null,
  });

  const drivers = query.data ?? [];

  if (repoPath === null || drivers.length === 0) return null;
  if (dismissedRepos.has(repoPath)) return null;

  return (
    <div className="alert alert-warning mx-2 mt-2 items-start gap-2 rounded-lg text-sm">
      {/* 閉じるボタンは GitErrorBanner と同じ位置（左端固定）に揃える。 */}
      <button
        type="button"
        aria-label={tr("browseSpreadsheetView.close")}
        title={tr("browseSpreadsheetView.close")}
        className="btn btn-circle btn-xs btn-neutral shrink-0"
        onClick={() => setDismissedRepos((prev) => new Set(prev).add(repoPath))}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-3.5 w-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>

      {/* alert-warning（amber 地）の上では、グローバルの pre/code 暗色スタイルを継承すると
          暗地＋暗文字で読めなくなる。この通知内の code チップは明るい地＋通常文字で上書きする。 */}
      <ul className="flex min-w-0 flex-1 flex-col gap-2">
        {drivers.map((d) => (
          <li key={d.key} className="flex flex-col gap-1">
            <span>
              {tr("brokenDiffDriverNotice.missingExternalDiffDriverSettingsRemain")}{" "}
              <code className="rounded bg-base-100 px-1 text-base-content">{d.key}</code>
              {" → "}
              <code className="rounded bg-base-100 px-1 text-base-content">{d.program}</code>
              {tr("brokenDiffDriverNotice.thisAlsoAffectsTheCommandLine")}{" "}
              <code className="rounded bg-base-100 px-1 text-base-content">git diff</code>{" "}
              {tr("brokenDiffDriverNotice.fails")}
              <code className="rounded bg-base-100 px-1 text-base-content">{`git config --unset ${d.key}`}</code>{" "}
              {tr("brokenDiffDriverNotice.youCanRemoveThemWith")}
            </span>
            <code
              className="w-fit select-all rounded bg-base-100 px-1.5 py-0.5 text-xs text-base-content"
              title={tr("brokenDiffDriverNotice.clickToSelectAllThenCopy")}
            >
              {`git config --unset ${d.key}`}
            </code>
          </li>
        ))}
      </ul>
    </div>
  );
}

import { tr } from "../../lib/i18n";
import { useQuery } from "@tanstack/react-query";

import type { ContentRef } from "../../domain/diff";
import { MediaCompareBody, type MediaSide } from "../diff/MediaDiffView";
import { mediaKind } from "../diff/mediaKind";
import { browseQueryKey, gitBrowseFileSource, type BrowseFileSource } from "./browseFileSource";
import { useWorkspaceRoot } from "../../lib/workspaceKind";

const WORKDIR: ContentRef = { kind: "workdir" };
const NOTE = "flex flex-1 items-center justify-center p-4 text-xs opacity-70";

/**
 * 閲覧モードの単一メディア（画像/動画）ビューア。差分用の MediaCompareBody を再利用するが、
 * 比較ではなく「片側のみ」を表示する: modified 側だけに作業ツリーの data URL を渡し、
 * original 側は present=false（存在しない側）にする。MediaCompareBody は片側だけのとき、
 * その 1 枚を「新規」ラベル付きの単一表示にフォールバックする（比較 UI は出さない）。
 * data URL 取得は既存の fileDataUrl（workdir）をそのまま使う。
 */
export function BrowseMediaView({
  path,
  fileSource = gitBrowseFileSource,
}: {
  path: string;
  fileSource?: BrowseFileSource;
}) {
  const repoPath = useWorkspaceRoot();
  const kind = mediaKind(path);

  const query = useQuery({
    queryKey: browseQueryKey(["fileDataUrl", repoPath, path, WORKDIR], fileSource),
    queryFn: () => fileSource.fileDataUrl(path, WORKDIR),
    enabled: Boolean(repoPath && path),
  });

  if (!kind) {
    return <div className={NOTE}>{tr("browseMediaView.previewUnavailable")}</div>;
  }
  if (!query.isLoading && query.data === null) {
    return (
      <div className="flex flex-1 items-center justify-center p-4">
        <div className="flex max-w-md flex-col gap-3 rounded-md border border-base-300 p-4 text-xs">
          <p className="opacity-70">
            {tr("browseMediaView.thisMediaCannotBeDisplayedIn")}
          </p>
        </div>
      </div>
    );
  }

  const absent: MediaSide = { present: false, loading: false, url: null };
  const shown: MediaSide = { present: true, loading: query.isLoading, url: query.data ?? null };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <MediaCompareBody kind={kind} original={absent} modified={shown} />
    </div>
  );
}

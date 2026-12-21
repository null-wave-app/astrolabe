import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState, type Ref } from "react";
import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import type { CommandLogEntry } from "../../domain/types";
import { formatDuration, formatLogTime, isFailedEntry } from "./logFormat";

/**
 * 実行ログタブの query key（invalidate 用）。バックエンドはアクティブ repo の
 * エントリのみ返すので、repoPath を key に含めて repo 切替で切り替わるようにする。
 */
export function commandHistoryQueryKey(repoPath: string | null) {
  return ["commandHistory", repoPath] as const;
}


/**
 * 実行ログタブ（§12 監査ログ）。アプリが実行した git コマンド履歴を新しい順に表示する。
 * `active` はこのタブが前面かどうか。前面になった/パネルが開いた時に自動で再取得する。
 */
export function CommandHistoryTab({ active }: { active: boolean }) {
  const repoPath = useAppStore((s) => s.repoPath);
  const query = useQuery({
    queryKey: commandHistoryQueryKey(repoPath),
    queryFn: () => workspace.commandHistory(200),
  });

  // タブが前面になった時に最新化（パネルオープン時は open→マウントで初回取得が走る）。
  useEffect(() => {
    if (active) void query.refetch();
    // refetch は安定参照。active の立ち上がりだけを見たいので依存は active のみ。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const [errorsOnly, setErrorsOnly] = useState(false);
  const [actionsOnly, setActionsOnly] = useState(false);
  // 選択行はエントリ参照で追跡する（filter はサブセットで参照は不変なので、
  // フィルタ切替をまたいで同一エントリを同定できる）。
  const [selected, setSelected] = useState<CommandLogEntry | null>(null);
  const selectedRowRef = useRef<HTMLDivElement | null>(null);
  const prevErrorsOnly = useRef(errorsOnly);

  const allEntries = query.data ?? [];
  const actionEntries = actionsOnly ? allEntries.filter((entry) => entry.userInitiated) : allEntries;
  const entries = errorsOnly ? actionEntries.filter(isFailedEntry) : actionEntries;

  // 「エラーのみ」を OFF に切り替えた直後、直前まで見ていた選択エントリ（エラー）を
  // 全件リストの中でセンター表示する。周辺ログを文脈付きで読めるようにするため。
  // effect は DOM コミット後に走るので、この時点で選択行の ref は再取得済み。
  useEffect(() => {
    if (prevErrorsOnly.current && !errorsOnly && selected) {
      selectedRowRef.current?.scrollIntoView({ block: "center" });
    }
    prevErrorsOnly.current = errorsOnly;
  }, [errorsOnly, selected]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
        <span className="min-w-0 flex-1 truncate opacity-60">
          {query.isFetching ? tr("commandHistoryTab.updating") : tr("commandHistoryTab.items", entries.length)}
        </span>
        <label className="flex shrink-0 cursor-pointer items-center gap-1 opacity-70">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={errorsOnly}
            onChange={(e) => setErrorsOnly(e.target.checked)}
          />
          {tr("commandHistoryTab.errorsOnly")}
        </label>
        <label className="flex shrink-0 cursor-pointer items-center gap-1 opacity-70" title={tr("commandHistoryTab.showOnlyUserStartedOperations")}>
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={actionsOnly}
            onChange={(e) => setActionsOnly(e.target.checked)}
          />
          {tr("commandHistoryTab.actionsOnly")}
        </label>
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          aria-label={tr("commandLogModal.reload")}
          title={tr("commandLogModal.reload")}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshIcon />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto font-mono text-xs">
        {query.isError ? (
          <div className="p-3 text-error">{tr("commandHistoryTab.couldNotLoadHistory")}</div>
        ) : entries.length === 0 && !query.isLoading ? (
          <div className="p-3 opacity-50">{tr("commandHistoryTab.noRecordsYet")}</div>
        ) : (
          entries.map((entry, i) => (
            <LogRow
              key={`${entry.timestamp}-${i}`}
              entry={entry}
              selected={entry === selected}
              rowRef={entry === selected ? selectedRowRef : undefined}
              onSelect={() => setSelected(entry)}
            />
          ))
        )}
      </div>
    </div>
  );
}

/** 再読み込みボタンのアイコン（Feather refresh-cw 相当の円環矢印）。 */
function RefreshIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="23 4 23 10 17 10" />
      <polyline points="1 20 1 14 7 14" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </svg>
  );
}

function LogRow({
  entry,
  selected,
  rowRef,
  onSelect,
}: {
  entry: CommandLogEntry;
  selected: boolean;
  rowRef?: Ref<HTMLDivElement>;
  onSelect: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const ok = entry.exitCode != null ? entry.exitCode === 0 : entry.success;
  const hasStderr = !!entry.stderr && entry.stderr.trim().length > 0;
  const isUserAction = entry.userInitiated === true;
  const commandText = entry.kind === "git" || !entry.kind ? `git ${entry.args.join(" ")}` : entry.args.join(" ");

  return (
    <div
      ref={rowRef}
      className={`border-b border-base-300/50 ${selected ? "row-selected" : isUserAction ? "bg-primary/10" : "bg-base-200"}`}
      onClick={onSelect}
    >
      <button
        type="button"
        className={`flex w-full items-center gap-2 px-2 py-1 text-left ${
          hasStderr ? "cursor-pointer hover:bg-base-300/40" : "cursor-default"
        }`}
        onClick={hasStderr ? () => setExpanded((v) => !v) : undefined}
        aria-expanded={hasStderr ? expanded : undefined}
      >
        <span className={ok ? "text-success" : "text-error"} aria-hidden="true">
          {ok ? "✓" : "✕"}
        </span>
        <span
          className={`shrink-0 rounded px-1 text-[0.6rem] font-sans ${
            isUserAction ? "bg-primary/15 text-primary" : "bg-base-300 text-base-content/60"
          }`}
          title={isUserAction ? tr("commandHistoryTab.userAction") : tr("commandHistoryTab.systemAndDiagnosticLogs")}
        >
          {isUserAction ? tr("commandHistoryTab.operation") : "System"}
        </span>
        <span className="shrink-0 tabular-nums opacity-50" title={new Date(entry.timestamp).toLocaleString()}>
          {formatLogTime(entry.timestamp)}
        </span>
        <span
          className="min-w-0 flex-1 cursor-text select-text truncate"
          title={tr("commandHistoryTab.dragToCopy")}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {commandText}
        </span>
        {hasStderr && (
          <span className="shrink-0 opacity-40" aria-hidden="true">
            {expanded ? "▾" : "▸"}
          </span>
        )}
        <span className="shrink-0 tabular-nums opacity-50">{formatDuration(entry.durationMs)}</span>
      </button>
      {hasStderr && expanded && (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all bg-base-300/40 px-3 py-2 text-[0.7rem] leading-relaxed text-error">
          {entry.stderr}
        </pre>
      )}
    </div>
  );
}

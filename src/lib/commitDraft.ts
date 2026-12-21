const KEY = "gitgui.commitDraftByRepo";

type Drafts = Record<string, string>;

function readDrafts(): Drafts {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([path, message]) => typeof path === "string" && typeof message === "string"),
    );
  } catch {
    return {};
  }
}

function writeDrafts(drafts: Drafts): void {
  if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify(drafts));
}

export function getCommitDraft(repoPath: string | null): string {
  return repoPath ? readDrafts()[repoPath] ?? "" : "";
}

export function setCommitDraft(repoPath: string | null, message: string): void {
  if (!repoPath) return;
  const drafts = readDrafts();
  if (message.length === 0) delete drafts[repoPath];
  else drafts[repoPath] = message;
  writeDrafts(drafts);
}

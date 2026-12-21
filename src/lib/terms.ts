import { tr } from "./i18n";
/**
 * 用語エンジン（辞書 + 純粋リゾルバ）。
 *
 * Git の用語は「やさしい（平易な日本語）」「Git用語（生の git 語彙）」「カスタム
 * （ユーザー上書き、無ければ選んだベースにフォールバック）」の3レベルで出し分ける。
 * どのレベルでも description（一言説明）は常に付く（初心者にも熟練者にも有用なため）。
 *
 * CommitGraphPanel.tsx の COMMIT_MENU が最初の移行元。id 命名はそこのコメントに
 * 合わせて "commit.<category>.<mode>" 形式（例: "commit.reset.hard"）。
 */

export type TermLevel = "plain" | "git" | "custom";

/** level==="custom" のとき、ユーザーが上書きしていない用語のフォールバック先。 */
export type TermCustomBase = "plain" | "git";

export interface TermDef {
  id: string;
  /** やさしい（平易な日本語）表現。 */
  plain: string;
  /** Git用語（生の git フラグ/コマンド名）表現。 */
  git: string;
  /** レベルによらず常に表示する一言説明（省略可）。 */
  description?: string;
}

/** 解決済みの表示テキスト。 */
export interface ResolvedTerm {
  label: string;
  description?: string;
}

/**
 * 用語辞書。CommitGraphPanel.tsx の COMMIT_MENU（コミット右クリックメニュー）から
 * 移行した必須セットに加え、共通の git 語彙（fetch/pull/push/clone/stash/merge/rebase/
 * checkout/switch/discard/amend/tag など）と、サイドバーで使う名詞（branch/remote/tag/
 * stash/HEAD/upstream/origin/index/working tree）を追加している。
 * まだ UI からは参照されない語彙も多いが、将来 t(id) で呼べるように先に辞書へ入れてある。
 */
export const TERMS: TermDef[] = [
  {
    id: "commit.checkout.detached",
    plain: tr("terms.viewThisPointDetached"),
    git: "checkout（detached HEAD）",
    description: tr("terms.viewThisCommitWithoutCheckingOut"),
  },
  {
    id: "commit.reset.soft",
    plain: tr("terms.returnWithChanges"),
    git: "reset --soft",
    description: tr("terms.undoTheCommitOnlyLeaveChanges"),
  },
  {
    id: "commit.reset.mixed",
    plain: tr("terms.goBackAndUnstageChanges"),
    git: "reset --mixed",
    description: tr("terms.undoCommitUnstageChangesRemainIn"),
  },
  {
    id: "commit.reset.hard",
    plain: tr("terms.discardEverythingAndRestore"),
    git: "reset --hard",
    description: tr("terms.discardAllChangesThisCannotBe"),
  },
  {
    id: "commit.revert",
    plain: tr("terms.createARevertCommit"),
    git: "revert",
    description: tr("terms.createANewCommitThatReverses"),
  },
  {
    id: "commit.cherryPick",
    plain: tr("terms.applyThisCommit"),
    git: "cherry-pick",
    description: tr("terms.applyThisCommitSChangesTo"),
  },
  // ── 以下、trivial な共通語彙（将来の移行先の足がかり）。 ──────────
  {
    id: "remote.fetch",
    plain: tr("terms.checkForUpdates"),
    git: "fetch",
    description: tr("terms.getTheLatestRemoteUpdatesWithout"),
  },
  {
    id: "remote.pull",
    plain: tr("terms.pullTheLatestChanges"),
    git: "pull",
    description: tr("terms.fetchRemoteChangesAndApplyThem"),
  },
  {
    id: "remote.push",
    plain: tr("terms.sendChanges"),
    git: "push",
    description: tr("terms.pushLocalCommitsToTheRemote"),
  },
  {
    id: "repo.clone",
    plain: tr("terms.clone"),
    git: "clone",
    description: tr("terms.copyTheEntireRemoteRepositoryTo"),
  },
  {
    id: "workspace.stash",
    plain: tr("terms.temporarilySetAsideYourWork"),
    git: "stash",
    description: tr("terms.temporarilySetAsideUncommittedChanges"),
  },
  {
    id: "branch.merge",
    plain: tr("terms.mergeChanges"),
    git: "merge",
    description: tr("terms.mergeAnotherBranchSChangesInto"),
  },
  {
    id: "branch.rebase",
    plain: tr("terms.rebase"),
    git: "rebase",
    description: tr("terms.replayCommitsOnAnotherBase"),
  },
  {
    id: "workspace.stash.save",
    plain: tr("terms.stashChanges"),
    git: "stash push",
    description: tr("terms.saveUncommittedChangesToTheStash"),
  },
  {
    id: "workspace.stash.pop",
    plain: tr("terms.restoreStashedChanges"),
    git: "stash pop",
    description: tr("terms.restoreTheStashedChangesToThe"),
  },
  {
    id: "branch.checkout",
    plain: tr("terms.switchCheckout"),
    git: "checkout",
    description: tr("terms.switchTheWorkingTreeToA"),
  },
  {
    id: "branch.switch",
    plain: tr("terms.switchBranches"),
    git: "switch",
    description: tr("terms.changeTheWorkingBranchANewer"),
  },
  {
    id: "workspace.discard",
    plain: tr("terms.discardChanges"),
    git: "checkout -- / restore",
    description: tr("terms.discardUncommittedChangesAndReturnTo"),
  },
  {
    id: "commit.amend",
    plain: tr("terms.amendTheLastCommit"),
    git: "commit --amend",
    description: tr("terms.editTheContentsOrMessageOf"),
  },
  {
    id: "commit.create",
    plain: tr("terms.commit"),
    git: "commit",
    description: tr("terms.recordChanges"),
  },
  {
    id: "tag.create",
    plain: tr("terms.createTag"),
    git: "tag",
    description: tr("terms.tagASpecificCommitForA"),
  },
  // ── Workspace の表示切替（サイドバー最上部）───────────────────
  // 「複合機能なので一言で言い切れない」ので、ラベルは短く、実体は description に寄せる。
  // やさしい=日本語 / Git用語=作業の呼び名（Staging・History・Explorer）。
  {
    id: "view.changes",
    plain: tr("terms.changes"),
    git: "Staging",
    description: tr("terms.chooseChangesToCommitByFile"),
  },
  {
    id: "view.history",
    plain: tr("terms.history"),
    git: "History",
    description: tr("terms.followTheCommitHistoryInA"),
  },
  {
    id: "view.files",
    plain: tr("terms.files"),
    git: "Explorer",
    description: tr("terms.browseTheWorkingTreeAsA"),
  },
  // ── 名詞・サイドバーのセクション ─────────────────────────────
  {
    id: "noun.branch",
    plain: tr("terms.branch"),
    git: "branch",
    description: tr("terms.aLineOfDevelopmentThatTracks"),
  },
  {
    id: "noun.remote",
    plain: tr("terms.remote"),
    git: "remote",
    description: tr("terms.aRepositoryRegisteredAsAShared"),
  },
  {
    id: "noun.tag",
    plain: tr("terms.tags"),
    git: "tag",
    description: tr("terms.aTagAttachedToASpecific"),
  },
  {
    id: "noun.stash",
    plain: tr("terms.stashedChanges"),
    git: "stash",
    description: tr("terms.uncommittedChangesSetAsideForLater"),
  },
  {
    id: "noun.head",
    plain: tr("terms.currentLocationHead"),
    git: "HEAD",
    description: tr("terms.currentlyCheckedOutCommitBranch"),
  },
  {
    id: "noun.upstream",
    plain: tr("terms.upstreamBranch"),
    git: "upstream",
    description: tr("terms.theRemoteBranchTrackedByThis"),
  },
  {
    id: "noun.origin",
    plain: tr("terms.defaultRemoteNameOrigin"),
    git: "origin",
    description: tr("terms.defaultRemoteNameAssignedWhenCloning"),
  },
  {
    id: "noun.index",
    plain: tr("terms.staging"),
    git: "index",
    description: tr("terms.placeToKeepChangesForThe"),
  },
  {
    id: "noun.workingTree",
    plain: tr("terms.workingTree"),
    git: "working tree",
    description: tr("terms.theFilesYouAreActuallyEditing"),
  },
];

const TERMS_BY_ID: ReadonlyMap<string, TermDef> = new Map(TERMS.map((t) => [t.id, t]));

/** id から TermDef を引く（無ければ undefined）。 */
export function getTermDef(id: string): TermDef | undefined {
  return TERMS_BY_ID.get(id);
}

export interface ResolveTermOptions {
  level: TermLevel;
  /** level==="custom" のときのフォールバック先。 */
  customBase: TermCustomBase;
  /** id → ユーザー上書き文字列。 */
  custom: Record<string, string>;
}

/**
 * 純粋リゾルバ: 辞書 id と現在の表示設定から、表示すべき label/description を決める。
 * - level==="plain" → plain
 * - level==="git"   → git
 * - level==="custom" → custom[id]（あれば）、無ければ customBase に応じて git/plain
 * - description は常に TermDef のもの（レベル非依存）。
 * - 未知の id はラベルを id 自身にフォールバックし、description は付けない（安全側）。
 */
export function resolveTerm(id: string, options: ResolveTermOptions): ResolvedTerm {
  const def = getTermDef(id);
  if (!def) return { label: id };

  const { level, customBase, custom } = options;
  if (level === "plain") return { label: def.plain, description: def.description };
  if (level === "git") return { label: def.git, description: def.description };

  // level === "custom"
  const override = custom[id];
  if (override !== undefined && override !== "") {
    return { label: override, description: def.description };
  }
  return { label: customBase === "git" ? def.git : def.plain, description: def.description };
}

export type {
  WorkspaceService,
  LogOptions,
  CommitInput,
  SwitchOptions,
  PullOptions,
  PushOptions,
  CloneOptions,
} from "./WorkspaceService";

export { TauriWorkspaceService } from "./TauriWorkspaceService";

import { TauriWorkspaceService } from "./TauriWorkspaceService";
import { withGitActivity } from "./gitActivity";
import { useAppStore } from "../store/app";

/** アプリ全体で共有する WorkspaceService の singleton。 */
export const workspace = withGitActivity(new TauriWorkspaceService(), {
  begin: () => useAppStore.getState().beginBranchSwitch(),
  finish: () => useAppStore.getState().finishBranchSwitch(),
});

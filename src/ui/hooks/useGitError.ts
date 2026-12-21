import { isGitError, type GitError } from "../../domain/errors";
import { useAppStore } from "../../store/app";

/**
 * workspace.* の呼び出しを try/catch し、GitError なら共有ストアに積んで
 * DaisyUI アラート（GitErrorBanner）に表示させる。react-query の
 * mutation の onError にそのまま渡せる形にしてある。
 */
export function useGitErrorHandler(): (error: unknown) => void {
  const setLastError = useAppStore((s) => s.setLastError);
  return (error: unknown) => {
    if (isGitError(error)) {
      if (error.kind === "canceled") return;
      setLastError(error);
    } else {
      const fallback: GitError = {
        kind: "unknown",
        message: error instanceof Error ? error.message : String(error),
      };
      setLastError(fallback);
    }
  };
}

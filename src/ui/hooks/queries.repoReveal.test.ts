import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { clearRepoQueriesBeforeReveal } from "./queries";

it("discards data cached under the selected repo before removing its loading cover", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    qc.setQueryData(["status", "repo-A"], { files: ["A"] });
    qc.setQueryData(["status", "repo-B"], { files: ["wrong previous repo"] });
    clearRepoQueriesBeforeReveal(qc, "repo-B");
    expect(qc.getQueryData(["status", "repo-B"])).toBeUndefined();
    expect(qc.getQueryData(["status", "repo-A"])).toEqual({ files: ["A"] });
  } finally {
    qc.clear();
  }
});

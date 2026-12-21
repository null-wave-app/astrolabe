import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BranchTree } from "./BranchTree";

it("shows local-only status alongside divergence from a differently named upstream", () => {
  const render = (remoteBranchNames: Set<string>) => renderToStaticMarkup(createElement(BranchTree, {
    branches: [{ name: "feature/demo/test", target: "abc", kind: "localBranch", isHead: true,
      upstream: "origin/main", ahead: 10, behind: 23 }],
    remoteBranchNames, searching: true, storageKey: "test",
  }));
  const local = render(new Set(["main"]));
  expect(local).toContain("ローカル");
  expect(local).toContain("↑10↓23");
  expect(render(new Set(["feature/demo/test"]))).not.toContain("ローカル");
});

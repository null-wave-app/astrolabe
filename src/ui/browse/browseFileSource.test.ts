import { describe, expect, it } from "vitest";

import { browseQueryKey, gitBrowseFileSource, type BrowseFileSource } from "./browseFileSource";

describe("browseQueryKey", () => {
  it("keeps the default Git keys unchanged", () => {
    expect(browseQueryKey(["fileSize", "repo", "notes.txt"], gitBrowseFileSource))
      .toEqual(["fileSize", "repo", "notes.txt"]);
  });

  it("scopes injected sources so same paths cannot reuse Git data", () => {
    const folderSource = { cacheKey: "folder:C:/notes" } as BrowseFileSource;
    expect(browseQueryKey(["fileSize", null, "notes.txt"], folderSource))
      .toEqual(["fileSize", null, "notes.txt", "folder:C:/notes"]);
  });
});

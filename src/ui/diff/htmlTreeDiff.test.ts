// @vitest-environment happy-dom
//
// DOMParser / Document は "node" 環境には無いため、このファイルだけ happy-dom 環境で
// 実行する(vitest.config.ts の既定は environment: "node"。他のテストへの影響を避けるため
// ファイル単位のオーバーライドに留める)。

import { describe, expect, it } from "vitest";

import {
  coalesceToBlocks,
  containerModifiedPaths,
  diffHtmlTrees,
  findMatchedAnchorPaths,
  isTextTarget,
  planRemovedMarkers,
  pruneContainerModified,
  resolveNodePath,
  stripTextTarget,
  textTargetPath,
} from "./htmlTreeDiff";

describe("diffHtmlTrees", () => {
  it("returns empty diff for identical trees", () => {
    const html = "<html><body><div><p>hello</p></div></body></html>";
    expect(diffHtmlTrees(html, html)).toEqual({ added: [], removed: [], modified: [] });
  });

  it("detects an added node", () => {
    const oldHtml = "<html><body><p>a</p></body></html>";
    const newHtml = "<html><body><p>a</p><p>b</p></body></html>";
    const diff = diffHtmlTrees(oldHtml, newHtml);
    expect(diff.added).toEqual(["html:0/body:0/p:1"]);
    expect(diff.removed).toEqual([]);
    expect(diff.modified).toEqual([]);
  });

  it("detects a removed node", () => {
    const oldHtml = "<html><body><p>a</p><p>b</p></body></html>";
    const newHtml = "<html><body><p>a</p></body></html>";
    const diff = diffHtmlTrees(oldHtml, newHtml);
    expect(diff.removed).toEqual(["html:0/body:0/p:1"]);
    expect(diff.added).toEqual([]);
    expect(diff.modified).toEqual([]);
  });

  it("detects a modified node by changed direct text", () => {
    const oldHtml = "<html><body><p>hello</p></body></html>";
    const newHtml = "<html><body><p>goodbye</p></body></html>";
    const diff = diffHtmlTrees(oldHtml, newHtml);
    expect(diff.modified).toEqual(["html:0/body:0/p:0"]);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
  });

  it("detects a modified node by changed attribute", () => {
    const oldHtml = '<html><body><div class="a">x</div></body></html>';
    const newHtml = '<html><body><div class="b">x</div></body></html>';
    const diff = diffHtmlTrees(oldHtml, newHtml);
    expect(diff.modified).toEqual(["html:0/body:0/div:0"]);
  });

  it("does not enumerate descendants of an added node", () => {
    const oldHtml = "<html><body><p>a</p></body></html>";
    const newHtml = "<html><body><p>a</p><div><span>b</span><em>c</em></div></body></html>";
    const diff = diffHtmlTrees(oldHtml, newHtml);
    // div 自体だけが added。中の span/em は div のパスの子孫なので列挙しない。
    expect(diff.added).toEqual(["html:0/body:0/div:0"]);
  });

  it("does not enumerate descendants of a removed node", () => {
    const oldHtml = "<html><body><p>a</p><div><span>b</span><em>c</em></div></body></html>";
    const newHtml = "<html><body><p>a</p></body></html>";
    const diff = diffHtmlTrees(oldHtml, newHtml);
    expect(diff.removed).toEqual(["html:0/body:0/div:0"]);
  });

  it("handles nested structural changes across multiple levels", () => {
    const oldHtml = "<html><body><section><div><p>one</p></div></section></body></html>";
    const newHtml =
      "<html><body><section><div><p>one</p><p>two</p></div><aside>new</aside></section></body></html>";
    const diff = diffHtmlTrees(oldHtml, newHtml);
    expect(diff.added.sort()).toEqual(
      ["html:0/body:0/section:0/div:0/p:1", "html:0/body:0/section:0/aside:0"].sort(),
    );
    expect(diff.removed).toEqual([]);
    expect(diff.modified).toEqual([]);
  });
});

describe("resolveNodePath", () => {
  it("resolves a path back to the corresponding element", () => {
    const doc = new DOMParser().parseFromString(
      "<html><body><div><p>first</p><p>second</p></div></body></html>",
      "text/html",
    );
    const el = resolveNodePath(doc, "html:0/body:0/div:0/p:1");
    expect(el?.textContent).toBe("second");
  });

  it("returns null when the path does not exist in the document", () => {
    const doc = new DOMParser().parseFromString("<html><body><p>only</p></body></html>", "text/html");
    expect(resolveNodePath(doc, "html:0/body:0/p:5")).toBeNull();
    expect(resolveNodePath(doc, "html:0/body:0/div:0")).toBeNull();
  });

  it("round-trips every path produced by diffHtmlTrees against the new document", () => {
    const oldHtml = "<html><body><p>a</p></body></html>";
    const newHtml = "<html><body><p>a</p><div><span>b</span></div></body></html>";
    const diff = diffHtmlTrees(oldHtml, newHtml);
    const newDoc = new DOMParser().parseFromString(newHtml, "text/html");
    for (const path of diff.added) {
      expect(resolveNodePath(newDoc, path)).not.toBeNull();
    }
  });
});

describe("findMatchedAnchorPaths", () => {
  it("returns nothing for completely different trees", () => {
    const oldHtml = "<html><body><p>a</p></body></html>";
    const newHtml = "<html><body><div>b</div></body></html>";
    // html/body 自体は一致するので最低限それらは含まれる。
    const matched = findMatchedAnchorPaths(oldHtml, newHtml);
    expect(matched).toContain("html:0");
    expect(matched).toContain("html:0/body:0");
    expect(matched).not.toContain("html:0/body:0/p:0");
  });

  it("includes unchanged nodes but excludes added/removed/modified ones", () => {
    const oldHtml = "<html><body><p>same</p><p>old</p><div>gone</div></body></html>";
    const newHtml = "<html><body><p>same</p><p>new</p><span>fresh</span></body></html>";
    const matched = findMatchedAnchorPaths(oldHtml, newHtml);
    expect(matched).toContain("html:0/body:0/p:0"); // "same" は不変
    expect(matched).not.toContain("html:0/body:0/p:1"); // old→new: 内容変更
    expect(matched).not.toContain("html:0/body:0/div:0"); // 旧のみ(削除)
    expect(matched).not.toContain("html:0/body:0/span:0"); // 新のみ(追加)
  });

  it("returns every shared path for identical trees", () => {
    const html = "<html><body><div><p>hello</p></div></body></html>";
    const matched = findMatchedAnchorPaths(html, html);
    // DOMParser は <head> を書かなくても暗黙に補うため、それも一致するパスに含まれる。
    expect(matched.sort()).toEqual(
      [
        "html:0",
        "html:0/head:0",
        "html:0/body:0",
        "html:0/body:0/div:0",
        "html:0/body:0/div:0/p:0",
      ].sort(),
    );
  });
});

describe("planRemovedMarkers", () => {
  it("returns nothing when there are no removed blocks", () => {
    expect(planRemovedMarkers("<html><body><p>a</p></body></html>", [], ["html:0"])).toEqual([]);
  });

  it("anchors a removed block to its nearest preceding common sibling (afterend)", () => {
    // 旧: p:0(共通) / p:1(削除) / p:2(共通)。p:1 の直前の共通アンカーは p:0。
    const oldHtml = "<html><body><p>keep</p><p>gone</p><p>tail</p></body></html>";
    const newHtml = "<html><body><p>keep</p><p>tail</p></body></html>";
    const matched = findMatchedAnchorPaths(oldHtml, newHtml);
    const markers = planRemovedMarkers(oldHtml, ["html:0/body:0/p:1"], matched);
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      removedPath: "html:0/body:0/p:1",
      anchorPath: "html:0/body:0/p:0",
      position: "afterend",
      tag: "p",
    });
  });

  it("falls back to the ancestor with afterbegin when no preceding sibling anchor exists", () => {
    // 旧 body の最初の子が削除ブロック。直前の共通アンカーは祖先 body:0 のみ。
    const oldHtml = "<html><body><div>gone</div><p>keep</p></body></html>";
    const newHtml = "<html><body><p>keep</p></body></html>";
    const matched = findMatchedAnchorPaths(oldHtml, newHtml);
    const markers = planRemovedMarkers(oldHtml, ["html:0/body:0/div:0"], matched);
    expect(markers).toHaveLength(1);
    expect(markers[0].anchorPath).toBe("html:0/body:0");
    expect(markers[0].position).toBe("afterbegin");
    expect(markers[0].tag).toBe("div");
  });

  it("returns markers in document (pre-order) order", () => {
    const oldHtml =
      "<html><body><p>keep</p><span>x</span><p>keep2</p><em>y</em></body></html>";
    const newHtml = "<html><body><p>keep</p><p>keep2</p></body></html>";
    const matched = findMatchedAnchorPaths(oldHtml, newHtml);
    const markers = planRemovedMarkers(
      oldHtml,
      ["html:0/body:0/em:0", "html:0/body:0/span:0"],
      matched,
    );
    expect(markers.map((m) => m.removedPath)).toEqual([
      "html:0/body:0/span:0",
      "html:0/body:0/em:0",
    ]);
  });
});

describe("coalesceToBlocks", () => {
  it("returns an empty array for empty input", () => {
    expect(coalesceToBlocks([])).toEqual([]);
  });

  it("keeps a single path unchanged", () => {
    expect(coalesceToBlocks(["html:0/body:0/p:0"])).toEqual(["html:0/body:0/p:0"]);
  });

  it("keeps unrelated (non-sibling, no shared parent) paths separate", () => {
    const paths = ["html:0/body:0/section:0/p:0", "html:0/body:0/aside:0/span:0"];
    expect(coalesceToBlocks(paths)).toEqual([...paths].sort());
  });

  it("dedupes a descendant when its ancestor is already in the set", () => {
    const paths = ["html:0/body:0/div:0", "html:0/body:0/div:0/p:0"];
    expect(coalesceToBlocks(paths)).toEqual(["html:0/body:0/div:0"]);
  });

  it("merges two siblings into their common parent", () => {
    const paths = ["html:0/body:0/div:0/p:0", "html:0/body:0/div:0/p:1"];
    expect(coalesceToBlocks(paths)).toEqual(["html:0/body:0/div:0"]);
  });

  it("merges three or more siblings into a single parent block", () => {
    const paths = [
      "html:0/body:0/div:0/p:0",
      "html:0/body:0/div:0/p:1",
      "html:0/body:0/div:0/p:2",
    ];
    expect(coalesceToBlocks(paths)).toEqual(["html:0/body:0/div:0"]);
  });

  it("cascades merges up multiple levels to the smallest enclosing container", () => {
    // section:0 の下に div:0(2子変更→div:0 に丸まる)と div:1(変更) がいる。
    // その丸め後、section:0 の直下の子として div:0 と div:1 の2つが並ぶので、
    // さらに section:0 まで丸まるはず。
    const paths = [
      "html:0/body:0/section:0/div:0/p:0",
      "html:0/body:0/section:0/div:0/p:1",
      "html:0/body:0/section:0/div:1",
    ];
    expect(coalesceToBlocks(paths)).toEqual(["html:0/body:0/section:0"]);
  });

  it("does not merge upward when only a single child under a parent changed", () => {
    // section:0 には div:0 の中の p:0 だけが変更されている(兄弟 p:1 等は変更なし)。
    // 兄弟が1つしかいないので div:0 より上には丸めない。
    const paths = ["html:0/body:0/section:0/div:0/p:0"];
    expect(coalesceToBlocks(paths)).toEqual(["html:0/body:0/section:0/div:0/p:0"]);
  });

  it("leaves a root-level path (no parent) as-is even alone", () => {
    expect(coalesceToBlocks(["html:0"])).toEqual(["html:0"]);
  });

  it("is idempotent (coalescing an already-coalesced set is a no-op)", () => {
    const paths = ["html:0/body:0/div:0/p:0", "html:0/body:0/div:0/p:1"];
    const once = coalesceToBlocks(paths);
    expect(coalesceToBlocks(once)).toEqual(once);
  });

  it("does NOT collapse multiple body-level blocks up to body (would be dropped as root)", () => {
    // body 直下に複数の変更ブロック。以前はこれが html:0/body:0 に丸まり、overlay が
    // html/body を除外するため枠ゼロになった(licenses.html の不具合)。body より浅くは
    // 巻き上げず、トップレベルの各ブロックを独立して残す。
    const paths = ["html:0/body:0/pre:0", "html:0/body:0/pre:1", "html:0/body:0/h2:0"];
    expect(coalesceToBlocks(paths)).toEqual([...paths].sort());
  });

  it("still merges deeper siblings but stops at body-level children", () => {
    // div:0 の中の 2つの子は div:0 に丸まる。body 直下の pre:0 は独立のまま(body には丸めない)。
    const paths = [
      "html:0/body:0/div:0/p:0",
      "html:0/body:0/div:0/p:1",
      "html:0/body:0/pre:0",
    ];
    expect(coalesceToBlocks(paths)).toEqual(["html:0/body:0/div:0", "html:0/body:0/pre:0"].sort());
  });

  it("honors a custom minMergedSegments (e.g. allow merging to body when explicitly requested)", () => {
    const paths = ["html:0/body:0/pre:0", "html:0/body:0/pre:1"];
    expect(coalesceToBlocks(paths, 2)).toEqual(["html:0/body:0"]);
  });
});

describe("Inline overlay pipeline on a fragment file (licenses.html shape)", () => {
  // licenses.html は <html>/<body> ラッパの無い断片。DOMParser が <style>→head、
  // 残りの <h2>/<small>/<pre> を body 直下に入れるので、変更はすべて body 直下(セグメント3)の
  // 兄弟になる。Inline オーバーレイは coalesceToBlocks(added∪modified) を描くので、これが
  // body:0 に丸まって消えないこと(=枠が必ず出ること)を実データ形状で保証する。
  const oldHtml =
    "<style>#x{}</style>" +
    "<h2>InvokeAI</h2><small>a</small><pre>mit-1</pre>" +
    "<h2>LDSR</h2><small>b</small><pre>bsd-1</pre>" +
    "<h2>ESRGAN</h2><small>c</small><pre>apache-1</pre>";
  const newHtml =
    "<style>#x{}</style>" +
    "<h2>InvokeAI</h2><small>a</small><pre>mit-1-EDITED</pre>" +
    "<h2>LDSR</h2><small>b</small><pre>bsd-1</pre>" +
    "<h2>ESRGAN-2</h2><small>c</small><pre>apache-1-EDITED</pre>";

  it("produces non-empty, body-level (never html/body), resolvable green blocks", () => {
    const diff = diffHtmlTrees(oldHtml, newHtml);
    const newOverlayPaths = [...diff.added, ...diff.modified];
    const greenBlocks = coalesceToBlocks(newOverlayPaths);

    // 変更があるので枠は必ず1つ以上。
    expect(greenBlocks.length).toBeGreaterThan(0);
    // ルート級(html:0 / html:0/body:0)には丸まらない(丸まると overlay が全除外して不可視化)。
    expect(greenBlocks).not.toContain("html:0");
    expect(greenBlocks).not.toContain("html:0/body:0");
    expect(greenBlocks.every((p) => p.split("/").length >= 3)).toBe(true);
    // 全ブロックが新ドキュメントで実要素に解決できる(= overlay boxes が作れる)。
    const newDoc = new DOMParser().parseFromString(newHtml, "text/html");
    for (const p of greenBlocks) {
      expect(resolveNodePath(newDoc, p)).not.toBeNull();
    }
  });
});

describe("pruneContainerModified — コンテナ modified が子孫の箱を吸収する不具合の回帰", () => {
  // 実データ licenses.html の形状: ライセンス文が <body>(や <div>)の「直下テキスト」としても
  // 存在し、文言変更でコンテナ自身が modified 化する。同時にその中の子要素(<pre> 等)も
  // 変わると、[コンテナ(modified), 子(modified)] という集合になる。これを coalesce に
  // かけると dedupeToMaximal がコンテナだけ残して子を吸収 → body/html だと inject で root
  // 除外され「枠が1つも出ない」。pruneContainerModified でコンテナを落とすことで根治する。
  const oldHtml = "<div>top</div>SHARED-OLD<p>child-old</p>";
  const newHtml = "<div>top</div>SHARED-NEW<p>child-new</p>";

  it("body 直下テキスト変更で body 自身が modified に入る(前提の確認)", () => {
    const diff = diffHtmlTrees(oldHtml, newHtml);
    // body 自身(直下テキスト SHARED-* 変更)と子 <p>(child-* 変更)の両方が modified。
    expect(diff.modified).toContain("html:0/body:0");
    expect(diff.modified.some((p) => p.endsWith("/p:0"))).toBe(true);
  });

  it("修正前の素朴な結合だと body に丸まって root 除外される(退行の再現)", () => {
    const diff = diffHtmlTrees(oldHtml, newHtml);
    const naive = coalesceToBlocks([...diff.added, ...diff.modified]);
    // body が子孫を吸収し、ルート級だけが残ってしまう。
    expect(naive).toContain("html:0/body:0");
  });

  it("コンテナ除去後は子孫(<p>)が残り、ルート級に丸まらない", () => {
    const diff = diffHtmlTrees(oldHtml, newHtml);
    const pruned = pruneContainerModified(diff);
    // 祖先コンテナ body:0 は落ち、葉の p:0 は残る。
    expect(pruned).not.toContain("html:0/body:0");
    expect(pruned.some((p) => p.endsWith("/p:0"))).toBe(true);

    const blocks = coalesceToBlocks([...diff.added, ...pruned]);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks).not.toContain("html:0");
    expect(blocks).not.toContain("html:0/body:0");
    // 実要素(<p>)へ解決でき、overlay box を作れる。
    const newDoc = new DOMParser().parseFromString(newHtml, "text/html");
    for (const p of blocks) {
      const el = resolveNodePath(newDoc, p);
      expect(el).not.toBeNull();
      expect(["P", "DIV", "PRE"]).toContain(el?.tagName);
    }
  });

  it("変更された子孫を持たない葉の modified はそのまま残す", () => {
    // <div> の属性だけ変わり、子孫に別の変更が無いケース: コンテナ扱いにしない。
    const diff = diffHtmlTrees('<div id="a">x</div>', '<div id="b">x</div>');
    const pruned = pruneContainerModified(diff);
    expect(pruned).toEqual(diff.modified);
    expect(pruned.some((p) => p.endsWith("/div:0"))).toBe(true);
  });

  it("containerModifiedPaths は pruneContainerModified の補集合(祖先コンテナ側)を返す", () => {
    const diff = diffHtmlTrees(oldHtml, newHtml);
    const containers = containerModifiedPaths(diff);
    const pruned = pruneContainerModified(diff);
    // 祖先コンテナ body:0 はこちら、葉 p:0 は pruned 側。重複なく modified を二分する。
    expect(containers).toContain("html:0/body:0");
    expect(containers.some((p) => p.endsWith("/p:0"))).toBe(false);
    expect([...containers, ...pruned].sort()).toEqual([...diff.modified].sort());
    expect(containers.some((p) => pruned.includes(p))).toBe(false);
  });

  it("text:: ターゲットのエンコード/デコードが往復する", () => {
    const p = "html:0/body:0";
    const t = textTargetPath(p);
    expect(isTextTarget(t)).toBe(true);
    expect(isTextTarget(p)).toBe(false);
    expect(stripTextTarget(t)).toBe(p);
    // 素のパスに stripTextTarget しても不変(冪等)。
    expect(stripTextTarget(p)).toBe(p);
  });
});

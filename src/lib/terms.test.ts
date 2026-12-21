import { describe, expect, it } from "vitest";

import { resolveTerm } from "./terms";

const ID = "commit.reset.hard"; // plain: "全部破棄して戻す" / git: "reset --hard"

describe("resolveTerm", () => {
  it("level=plain はやさしい表現を返す", () => {
    const r = resolveTerm(ID, { level: "plain", customBase: "plain", custom: {} });
    expect(r.label).toBe("全部破棄して戻す");
    expect(r.description).toBe("変更もろとも破棄。復元不可");
  });

  it("level=git は生の git 語彙を返す", () => {
    const r = resolveTerm(ID, { level: "git", customBase: "plain", custom: {} });
    expect(r.label).toBe("reset --hard");
    expect(r.description).toBe("変更もろとも破棄。復元不可");
  });

  it("level=custom かつ上書きが無ければ customBase=plain にフォールバックする", () => {
    const r = resolveTerm(ID, { level: "custom", customBase: "plain", custom: {} });
    expect(r.label).toBe("全部破棄して戻す");
  });

  it("level=custom かつ上書きが無ければ customBase=git にフォールバックする", () => {
    const r = resolveTerm(ID, { level: "custom", customBase: "git", custom: {} });
    expect(r.label).toBe("reset --hard");
  });

  it("level=custom かつ上書きがあればそれを返す（customBase に関わらず）", () => {
    const custom = { [ID]: "がっつりリセット" };
    expect(resolveTerm(ID, { level: "custom", customBase: "plain", custom }).label).toBe(
      "がっつりリセット",
    );
    expect(resolveTerm(ID, { level: "custom", customBase: "git", custom }).label).toBe(
      "がっつりリセット",
    );
  });

  it("description はレベルに関わらず常に同じ", () => {
    const desc = "変更もろとも破棄。復元不可";
    expect(resolveTerm(ID, { level: "plain", customBase: "plain", custom: {} }).description).toBe(
      desc,
    );
    expect(resolveTerm(ID, { level: "git", customBase: "plain", custom: {} }).description).toBe(
      desc,
    );
    expect(
      resolveTerm(ID, { level: "custom", customBase: "plain", custom: { [ID]: "x" } })
        .description,
    ).toBe(desc);
  });

  it("未知の id は id 自身を label にフォールバックし description は付かない", () => {
    const r = resolveTerm("no.such.term", { level: "plain", customBase: "plain", custom: {} });
    expect(r.label).toBe("no.such.term");
    expect(r.description).toBeUndefined();
  });

  it("空文字の上書きはフォールバック扱い（クリア済み扱い）", () => {
    const r = resolveTerm(ID, { level: "custom", customBase: "git", custom: { [ID]: "" } });
    expect(r.label).toBe("reset --hard");
  });
});

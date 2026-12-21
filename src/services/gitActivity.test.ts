import { afterEach, expect, it, vi } from "vitest";
import { getGitActivitySnapshot, withGitActivity } from "./gitActivity";

afterEach(() => { vi.useRealTimers(); });

it("shows slow concurrent operations and removes each when it settles", async () => {
  vi.useFakeTimers();
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const service = withGitActivity({
    fetch: () => new Promise<void>((done) => { resolve = done; }),
    push: () => new Promise<void>((_done, fail) => { reject = fail; }),
  });
  const fetch = service.fetch();
  const push = service.push();
  expect(getGitActivitySnapshot()).toHaveLength(0);
  vi.advanceTimersByTime(500);
  expect(getGitActivitySnapshot().map((item) => item.label)).toEqual(["Fetch", "Push"]);
  resolve();
  await fetch;
  expect(getGitActivitySnapshot().map((item) => item.label)).toEqual(["Push"]);
  reject(new Error("failed"));
  await expect(push).rejects.toThrow("failed");
  expect(getGitActivitySnapshot()).toHaveLength(0);
});

it("does not flash for fast operations and preserves method receiver and return values", async () => {
  vi.useFakeTimers();
  const service = withGitActivity({ value: 7, status() { return Promise.resolve(this.value); } });
  await expect(service.status()).resolves.toBe(7);
  vi.advanceTimersByTime(500);
  expect(getGitActivitySnapshot()).toHaveLength(0);
});

it("keeps worktree-switch guard active until each checkout settles, including failures", async () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const guard = { begin: vi.fn(), finish: vi.fn() };
  const service = withGitActivity({
    switchBranch: () => new Promise<void>((done) => { resolve = done; }),
    checkoutCommit: () => new Promise<void>((_done, fail) => { reject = fail; }),
  }, guard);
  const first = service.switchBranch();
  const second = service.checkoutCommit();
  expect(guard.begin).toHaveBeenCalledTimes(2);
  resolve();
  await first;
  expect(guard.finish).toHaveBeenCalledTimes(1);
  reject(new Error("checkout failed"));
  await expect(second).rejects.toThrow("checkout failed");
  expect(guard.finish).toHaveBeenCalledTimes(2);
});

it("counts repeated operations independently and handles synchronous errors", async () => {
  vi.useFakeTimers();
  const pending: Array<() => void> = [];
  const service = withGitActivity({
    log: () => new Promise<void>((done) => pending.push(done)),
    switchBranch: () => { throw new Error("unavailable"); },
  });
  const first = service.log();
  const second = service.log();
  expect(() => service.switchBranch()).toThrow("unavailable");
  vi.advanceTimersByTime(500);
  expect(getGitActivitySnapshot()).toEqual([{ label: "履歴を読み込み", count: 2 }]);
  pending[0]();
  await first;
  expect(getGitActivitySnapshot()).toEqual([{ label: "履歴を読み込み", count: 1 }]);
  pending[1]();
  await second;
  expect(getGitActivitySnapshot()).toEqual([]);
});

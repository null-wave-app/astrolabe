import { expect, it, vi } from "vitest";
import { createLatestSerialQueue } from "./latestSerialQueue";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

it("serializes backend opens and publishes only the newest rapid tab click", async () => {
  const queue = createLatestSerialQueue<string>();
  const first = deferred();
  const second = deferred();
  const opened: string[] = [];
  const published: string[] = [];
  const run = async (path: string, isLatest: () => boolean) => {
    opened.push(path);
    await (path === "A" ? first.promise : second.promise);
    if (isLatest()) published.push(path);
  };
  const a = queue.enqueue("A", run);
  await vi.waitFor(() => expect(opened).toEqual(["A"]));
  const b = queue.enqueue("B", run);
  expect(opened).toEqual(["A"]);
  first.resolve();
  await a;
  await Promise.resolve();
  expect(opened).toEqual(["A", "B"]);
  expect(published).toEqual([]);
  second.resolve();
  await b;
  expect(published).toEqual(["B"]);
});

it("skips a queued stale request even when the user clicks the same path again", async () => {
  const queue = createLatestSerialQueue<string>();
  const first = deferred();
  const opened = vi.fn();
  const firstRun = queue.enqueue("A", async () => { opened("first-A"); await first.promise; });
  await vi.waitFor(() => expect(opened).toHaveBeenCalledWith("first-A"));
  const skipped = queue.enqueue("B", async () => { opened("B"); });
  const last = queue.enqueue("A", async () => { opened("last-A"); });
  first.resolve();
  await Promise.all([firstRun, skipped, last]);
  expect(opened.mock.calls.map(([path]) => path)).toEqual(["first-A", "last-A"]);
  queue.cancel();
});

it("continues after a backend operation rejects", async () => {
  const queue = createLatestSerialQueue<string>();
  await expect(queue.enqueue("broken", async () => { throw new Error("open failed"); }))
    .rejects.toThrow("open failed");
  const published: string[] = [];
  await queue.enqueue("healthy", async (path) => { published.push(path); });
  expect(published).toEqual(["healthy"]);
});

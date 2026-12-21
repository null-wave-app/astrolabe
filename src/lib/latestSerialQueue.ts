/** Run one backend-active operation at a time. Only the newest request may publish UI state. */
export function createLatestSerialQueue<T>() {
  let latest = 0;
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue(value: T, run: (value: T, isLatest: () => boolean) => Promise<void>): Promise<void> {
      const ticket = ++latest;
      const isLatest = () => ticket === latest;
      // A failed operation must not poison the queue and block every later repository click.
      tail = tail.catch(() => undefined).then(() => isLatest() ? run(value, isLatest) : undefined);
      return tail;
    },
    cancel() { latest++; },
  };
}

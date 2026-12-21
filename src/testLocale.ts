// Snapshot and UI interaction tests use the Japanese locale on every host.
if (typeof navigator !== "undefined") {
  Object.defineProperty(navigator, "language", { configurable: true, value: "ja-JP" });
}

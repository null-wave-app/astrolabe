import { defineConfig } from "vitest/config";

// vite.config.ts はサーバ設定が Tauri dev 用に固定ポート等を強制するため、
// テストランナーは共有せず最小構成を別ファイルで持つ。
export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./src/testLocale.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});

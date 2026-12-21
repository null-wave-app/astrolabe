// Monaco の Web Worker セットアップ（Vite ネイティブの `?worker` import を使用）。
// vite.config.ts は他エージェントの担当のため変更しない。Vite は `?worker` を
// プラグイン無しでビルトイン対応しているため、ここだけで完結する。
//
// 言語別 worker（ts/json/css/html）は今回は用いない（YAGNI）。editor.worker だけで
// 標準エディタ機能（シンタックスハイライトはモナーク文法ベースで worker 不要、
// diff editor もこの worker で動く）は成立する。
//
// このモジュールは副作用のみを持つ（import "./monacoEnv"）。MonacoDiffSurface.ts から
// 一度だけ読み込まれる想定。

import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";

// monaco-editor 自身が `declare global { var MonacoEnvironment: Environment | undefined }`
// を提供しているため、ここで型を再宣言する必要はない。

self.MonacoEnvironment = {
  getWorker() {
    // 言語 ID に関わらず editor.worker で代用する。
    return new EditorWorker();
  },
};

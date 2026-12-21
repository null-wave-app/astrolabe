# Astrolabe Viewer SDK v1

設定の「Viewer プラグイン」に表示されるフォルダに、[作例](examples/astrolabe.psd-info)をフォルダごとコピーして「再読み込み」を押します。PSD を開き、Viewer で「PSD ヘッダー比較」を選ぶと、ファイル情報や変更前後の差を確認できます。レイヤー操作は内蔵Viewerで利用できます。外す場合は作例のフォルダを移動し、再読み込みしてください。本体の再ビルドは不要です。

## 作り方

- フォルダ名と manifest.json の id を一致させます。拡張子はドットなし、preview は閲覧、diff は差分です。[型定義](index.d.ts) を TypeScript の include に加えてください。
- UI と依存コードを単一の index.html（16 MiB 以内）にまとめます。初期化は本体が行います。bridge.js は同梱不要です。
- `const ctx = await window.astrolabe.ready` で相対パス、サイズ、取得元、表示モードなどを参照できます。閲覧時は modified、削除時は original のみが存在します。追加・削除や名前の変更にも対応してください。
- `await ctx.modified?.readBytes()` は ArrayBuffer、readText() は UTF-8 文字列を返します。必要なときだけ呼び、同じ側の読み取りは直列にします。片側128 MiBまでで、大きいファイルには確認が入ります。終了時には signal が中止されることがあります。
- Wasm はバイト列を埋め込み、`await WebAssembly.instantiate(bytes, imports)` で使用できます。外部 URL や隣接ファイルの取得、直接の Git・OS 操作には対応しません。表示領域は sandbox 付き iframe です。選択したファイルの内容が渡るので、信頼できるプラグインだけを導入してください。

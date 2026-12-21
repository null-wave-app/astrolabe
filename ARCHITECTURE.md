# アーキテクチャ / 実装ガイド（SubAgent 向け）

このリポジトリは **GitKraken の UI 思想を参考にした直感的な Git GUI**。
設計の全文は Obsidian 側の `設計メモ.md` / `実装機能一覧.md`（`the companion design-notes directory`）にある。

## スタック

- **Tauri 2 + Vite + React 19 + TypeScript**
- 状態: **Zustand** + **TanStack Query**、仮想化: **TanStack Virtual**
- style: **Tailwind v4 + DaisyUI v5**
- 差分/編集: **Monaco**（`@monaco-editor/react` + `monaco-editor`）
- Git: **Rust → `git` バイナリ子プロセス**（libgit2 は使わない）

## 契約（すでに Opus が定義済み。これを実装で埋める）

### フロント `src/`
- `domain/types.ts` … Commit / Branch / WorkingStatus / EolEntry 等の語彙
- `domain/diff.ts` … DiffSpec / FileDiff / FileContent / ContentRef
- `domain/errors.ts` … `GitError`（§17 翻訳層。生の git 文言を出さない）
- `services/WorkspaceService.ts` … **バックエンド呼び出しの interface**
- `surfaces/CodeSurface.ts` … `Viewable` / `Diffable` / `Mergeable`（当面 Monaco のみ）
- `graph/layout.ts` … `GraphLayoutEngine` と GraphLayout 型（★体験の核）

### バックエンド `src-tauri/src/`
- `domain.rs` … 上記 TS 型に serde(camelCase) で対応する Rust 型
- `git/mod.rs` … **`GitService` trait** + `GitError`（翻訳層）+ 入力オプション型

## 実装規約

1. **型の対応**：Rust 構造体は `#[serde(rename_all = "camelCase")]` で TS のフィールド名に一致させる。型を増やすときは TS/Rust 両方に足す（将来 tauri-specta で自動化予定）。
2. **エラーは翻訳して返す**：`GitService` は生の git stderr をそのまま投げず `GitError` に変換する。`raw` に原文を隠し、`kind`/`message`/`actions` を埋める。特に `UncommittedChangesBlockSwitch` / `LineEndingZombie` / `HostKeyUnknown` は §17 の要。
3. **GitService は同期（ブロッキング）**。Tauri command 層で `tokio::task::spawn_blocking` に載せてから `invoke` に公開する。
4. **git 実行**：`std::process::Command`。`--porcelain=v2`（status）、`git log` は機械可読フォーマット（`%H%x00%P%x00...` 等 NUL 区切り推奨）、diff は `-w` / `--ignore-cr-at-eol` を DiffOptions から渡す。pager は無効化（`--no-pager`）。
5. **グラフ（graph/layout.ts）**：swimlane アルゴリズム。エッジは「行ごとのセグメント」に分解して各行を自己完結させる（設計メモ §3.4）。レーン再利用で同時レーン数を最小化。ユニットテストを付ける。
6. **非ブロッキング**：巨大/バイナリファイルは `omitted=true` で内容取得をスキップ（§4, §14）。

## 共通化の置き場（散らかさない）

横断的な純粋ヘルパ・共有ロジックは決まった場所に集約する。同じ処理を各所で再実装しない。
- フロント: `src/lib/`（例 `src/lib/commit.ts` の `shortId`）。フレームワーク非依存の純粋関数。
- バックエンド: `src-tauri/src/util.rs`。git 出力パース等の共有ロジックもここか `git/` 配下の専用モジュールへ。

## MVP スコープ（P0）

repo を開く → コミットグラフ（色分け+仮想スクロール）→ ファイルクリックで差分（非ブロッキング）→ add/reset/commit → branch/switch/push/pull/fetch → 変更ファイル List → メッセージ検索。

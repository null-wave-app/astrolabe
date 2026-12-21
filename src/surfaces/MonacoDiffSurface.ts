import { tr } from "../lib/i18n";
import * as monaco from "monaco-editor";
import type { FileContent } from "../domain/diff";
import { parseConflictLines } from "../lib/conflictHighlight";
import type { Diffable, Viewable } from "./CodeSurface";
import { languageFromPath } from "./languageMap";
// worker 設定（副作用インポート）。monaco を触る前に一度だけ読み込めばよい。
import "./monacoEnv";

// Monaco のテーマはグローバル。アプリが dark 既定なので既定を vs-dark に。
// テーマ切替 UI（DaisyUI テーマ連動）は setCodeSurfaceTheme() を呼ぶ。
let currentTheme = "vs-dark";
export function setCodeSurfaceTheme(theme: string): void {
  currentTheme = theme;
  monaco.editor.setTheme(theme);
}
export function getCodeSurfaceTheme(): string {
  return currentTheme;
}

/**
 * Monaco に現在登録されている全言語（構文ハイライト言語ピッカー用）。id と表示名。
 * `monaco-editor` を import した時点で basic-languages（vb/csharp/php 等）が登録される。
 * 表示名でソートして返す。
 */
export function listMonacoLanguages(): { id: string; label: string }[] {
  return monaco.languages
    .getLanguages()
    .map((l) => ({ id: l.id, label: l.aliases?.[0] ?? l.id }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Monaco エディタのユーザー設定（設定モーダルの「エディタ」タブから変更される）。
 * WebView 全体の倍率とは別に Monaco の基準フォントサイズを管理する。
 *
 * モジュールローカルの `editorOptions` が「次に生成するエディタの既定値」を持ち、
 * `setEditorOptions()` は生成済みの全エディタ（複数の MonacoDiffSurface インスタンス
 * ＝ ドックされたペイン + モーダル等）にも即座に反映する。そのために生きている
 * エディタインスタンスを `liveStandaloneEditors`/`liveDiffEditors` に登録しておく。
 */
export interface EditorOptions {
  fontSize: number;
  wordWrap: "on" | "off";
  minimap: boolean;
  tabSize: number;
}

const DEFAULT_EDITOR_OPTIONS: EditorOptions = {
  fontSize: 13,
  wordWrap: "off",
  minimap: false,
  tabSize: 4,
};

let editorOptions: EditorOptions = { ...DEFAULT_EDITOR_OPTIONS };

const liveStandaloneEditors = new Set<monaco.editor.IStandaloneCodeEditor>();
const liveDiffEditors = new Set<monaco.editor.IStandaloneDiffEditor>();

function toStandaloneMonacoOptions(
  opts: EditorOptions,
): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    fontSize: opts.fontSize,
    wordWrap: opts.wordWrap,
    minimap: { enabled: opts.minimap },
    tabSize: opts.tabSize,
  };
}

/** 現在のエディタ設定（次に生成するエディタの既定値としても使う）。 */
export function getEditorOptions(): EditorOptions {
  return editorOptions;
}

/**
 * エディタ設定を更新し、生きている全エディタ（複数インスタンスにまたがる）に即反映する。
 * 永続化は呼び出し側（lib/editorSettings.ts 経由）の責務。
 */
export function setEditorOptions(opts: Partial<EditorOptions>): void {
  editorOptions = { ...editorOptions, ...opts };
  const standaloneOpts = toStandaloneMonacoOptions(editorOptions);

  for (const editor of liveStandaloneEditors) {
    editor.updateOptions(standaloneOpts);
  }
  for (const editor of liveDiffEditors) {
    // IDiffEditorOptions は IGlobalEditorOptions を継承しないため tabSize 等は
    // diff editor 自体の updateOptions では効かない。fontSize/wordWrap は
    // diff editor 側に適用する。tabSize/minimap は左右の子エディタに個別適用する
    // （minimap は diff editor 本体に渡しても子へ伝播せず、OFF にしても差分表示で
    //  ミニマップが消えないため、必ず両子エディタへ適用する）。
    editor.updateOptions({
      fontSize: editorOptions.fontSize,
      wordWrap: editorOptions.wordWrap,
    });
    const childOpts: monaco.editor.IEditorOptions &
      monaco.editor.IGlobalEditorOptions = {
      tabSize: editorOptions.tabSize,
      minimap: { enabled: editorOptions.minimap },
    };
    editor.getOriginalEditor().updateOptions(childOpts);
    editor.getModifiedEditor().updateOptions(childOpts);
  }
}

export interface ShowFileOptions {
  /** 既定 true（読み取り専用） */
  readOnly?: boolean;
  /** 言語 id の明示指定。指定時は `languageFromPath` より優先（閲覧ファイルビューの言語上書き用）。 */
  languageId?: string;
}

export interface ShowDiffOptions {
  /** modified 側を編集可能に。true の場合 original は常に readOnly（設計メモ §2）*/
  editableModified?: boolean;
  /** Monaco の ignoreTrimWhitespace（§4 whitespace 無視クイック）*/
  ignoreTrimWhitespace?: boolean;
  /**
   * 変わっていない領域を折りたたむか（Monaco hideUnchangedRegions.enabled）。
   * 既定 true（[差分] モード = hunk 表示）。false にすると全文がそのまま展開され、
   * それでも差分ハイライトは付いたまま（[全文] モード）。
   */
  hideUnchangedRegions?: boolean;
  /**
   * オプトインの自動高さモード（「一致ファイル全部」の縦積み用）。
   * true にすると:
   *  - scrollBeyondLastLine:false → 末尾に空白を作らず content 高さぴったりに収める。
   *  - scrollbar.alwaysConsumeMouseWheel:false → 内部スクロールが端に達したら wheel を
   *    親スクローラーに解放する（Monaco が wheel を奪って親が動かない“トラップ”を解消）。
   * 呼び出し側は showDiff 後に getContentHeight() を読みラッパー高さを決め、
   * onContentSizeChange() で content サイズ変化に追従する。
   * 既定（false）は従来どおり親の 100% 高さを埋める挙動（DiffModal 等はこちらのまま）。
   */
  autoHeight?: boolean;
  /**
   * 空白の可視化（Monaco renderWhitespace）。タブ→ / スペース· を見せる。
   * 既定 undefined（Monaco 既定 = "selection"）。セル詳細のように空白差が重要な
   * 局面で "all" を渡す。※ LF/CRLF の ↵ 表示は Monaco 非対応なので別問題。
   */
  renderWhitespace?: "none" | "boundary" | "selection" | "trailing" | "all";
  /**
   * Monaco の language id を明示指定する。指定時は `languageFromPath` より優先される。
   * 合成パス（拡張子で言語判定できない）を流すケース用。例: VBA マクロを "vb" に。
   */
  languageId?: string;
}

type Mode = "empty" | "file" | "diff" | "placeholder";

/**
 * Monaco (imperative API) 上に Viewable/Diffable を実装する CodeSurface。
 * React ラッパーは使わず、生の HTMLElement に mount する（設計メモ §2）。
 *
 * DOM 構成: mount() で受け取った el の下に file/diff/placeholder 用の
 * コンテナを一度だけ用意し、以後は display 切り替えで使い分ける
 * （エディタインスタンスの再生成コストを避ける）。
 */
export class MonacoDiffSurface implements Diffable, Viewable {
  private root: HTMLElement | null = null;

  private fileContainer: HTMLDivElement | null = null;
  private diffContainer: HTMLDivElement | null = null;
  private placeholderEl: HTMLDivElement | null = null;

  private standaloneEditor: monaco.editor.IStandaloneCodeEditor | null = null;
  private diffEditor: monaco.editor.IStandaloneDiffEditor | null = null;

  private fileModel: monaco.editor.ITextModel | null = null;
  private originalModel: monaco.editor.ITextModel | null = null;
  private modifiedModel: monaco.editor.ITextModel | null = null;

  private modifiedChangeCb: ((text: string) => void) | null = null;
  private modifiedChangeListener: monaco.IDisposable | null = null;

  // showFile() のスタンドアロンエディタ側の変更通知（設定モーダルの生テキスト編集で
  // dirty フラグを立てるのに使う。showDiff() 側の onModifiedChange と同じ形。）
  private fileChangeCb: ((text: string) => void) | null = null;
  private fileChangeListener: monaco.IDisposable | null = null;

  // hunk 単位ステージ用のグリフマージン・マーカー（modified 側エディタ）。
  // setHunkGlyphs() で行ごとにマーカーを置き、onGlyphClick() でクリックを購読する。
  private hunkGlyphs: monaco.editor.IEditorDecorationsCollection | null = null;
  private glyphClickCb: ((lineNumber: number) => void) | null = null;
  private glyphClickListener: monaco.IDisposable | null = null;

  // マージ競合マーカーのハイライト（modified 側エディタの whole-line decoration）。
  // setConflictHighlight(true) で有効化し、showDiff / 編集のたびに再計算する。
  private conflictHighlight = false;
  private conflictDecorations: monaco.editor.IEditorDecorationsCollection | null = null;
  /** 検索ヒット行の強調（highlightLine）。 */
  private lineHighlight: monaco.editor.IEditorDecorationsCollection | null = null;
  private conflictChangeListener: monaco.IDisposable | null = null;

  /** setSideBySide() で切り替える現在値。次に生成する diff editor にも適用する。 */
  private sideBySide = true;

  private mode: Mode = "empty";

  // ── CodeSurface ────────────────────────────────────────────────

  mount(el: HTMLElement): void {
    if (this.root === el) return;
    if (this.root) this.dispose();

    this.root = el;

    this.fileContainer = document.createElement("div");
    this.fileContainer.style.width = "100%";
    this.fileContainer.style.height = "100%";
    this.fileContainer.style.display = "none";

    this.diffContainer = document.createElement("div");
    this.diffContainer.style.width = "100%";
    this.diffContainer.style.height = "100%";
    this.diffContainer.style.display = "none";

    this.placeholderEl = document.createElement("div");
    this.placeholderEl.style.display = "none";
    this.placeholderEl.style.width = "100%";
    this.placeholderEl.style.height = "100%";
    this.placeholderEl.style.alignItems = "center";
    this.placeholderEl.style.justifyContent = "center";
    this.placeholderEl.style.color = "var(--code-surface-placeholder-color, #888)";
    this.placeholderEl.style.fontFamily = "var(--code-surface-font, monospace)";

    el.style.position ||= "relative";
    el.appendChild(this.fileContainer);
    el.appendChild(this.diffContainer);
    el.appendChild(this.placeholderEl);

    this.mode = "empty";
  }

  dispose(): void {
    this.disposeModifiedListener();
    this.modifiedChangeCb = null;

    this.disposeFileChangeListener();
    this.fileChangeCb = null;

    this.glyphClickListener?.dispose();
    this.glyphClickListener = null;
    this.glyphClickCb = null;
    this.hunkGlyphs?.clear();
    this.hunkGlyphs = null;

    this.conflictChangeListener?.dispose();
    this.conflictChangeListener = null;
    this.conflictDecorations?.clear();
    this.conflictDecorations = null;
    this.lineHighlight?.clear();
    this.lineHighlight = null;

    if (this.standaloneEditor) liveStandaloneEditors.delete(this.standaloneEditor);
    this.standaloneEditor?.dispose();
    this.standaloneEditor = null;
    if (this.diffEditor) liveDiffEditors.delete(this.diffEditor);
    this.diffEditor?.dispose();
    this.diffEditor = null;

    this.fileModel?.dispose();
    this.fileModel = null;
    this.originalModel?.dispose();
    this.originalModel = null;
    this.modifiedModel?.dispose();
    this.modifiedModel = null;

    this.fileContainer?.remove();
    this.fileContainer = null;
    this.diffContainer?.remove();
    this.diffContainer = null;
    this.placeholderEl?.remove();
    this.placeholderEl = null;

    this.root = null;
    this.mode = "empty";
  }

  // ── Viewable ────────────────────────────────────────────────────

  showFile(file: FileContent, opts?: ShowFileOptions): void {
    this.assertMounted();

    if (isUnavailable(file)) {
      this.showPlaceholder(placeholderMessage(file));
      return;
    }

    this.setActiveContainer("file");

    const editor = this.ensureStandaloneEditor();
    const language = opts?.languageId ?? languageFromPath(file.path);

    this.disposeFileChangeListener();
    // Monaco は editor が参照中の model を先に dispose すると内部処理が競合する。
    const previousModel = this.fileModel;
    editor.setModel(null);
    previousModel?.dispose();
    this.fileModel = monaco.editor.createModel(file.text, language);
    editor.setModel(this.fileModel);
    editor.updateOptions({ readOnly: opts?.readOnly ?? true });
    this.wireFileChangeListener();
  }

  /**
   * showFile() で表示中のスタンドアロンエディタの変更を購読する（設定モーダルの
   * dirty フラグ用）。showFile() を呼び直す（モデル張り替え）たびに自動で再配線する。
   */
  onFileChange(cb: (text: string) => void): void {
    this.fileChangeCb = cb;
    this.wireFileChangeListener();
  }

  private wireFileChangeListener(): void {
    this.disposeFileChangeListener();
    if (!this.fileChangeCb || !this.fileModel) return;
    const cb = this.fileChangeCb;
    const model = this.fileModel;
    this.fileChangeListener = model.onDidChangeContent(() => cb(model.getValue()));
  }

  private disposeFileChangeListener(): void {
    this.fileChangeListener?.dispose();
    this.fileChangeListener = null;
  }

  // ── Diffable ────────────────────────────────────────────────────

  showDiff(
    original: FileContent,
    modified: FileContent,
    opts?: ShowDiffOptions,
  ): void {
    this.assertMounted();

    if (isUnavailable(original) || isUnavailable(modified)) {
      const unavailable = isUnavailable(original) ? original : modified;
      this.showPlaceholder(placeholderMessage(unavailable));
      return;
    }

    this.setActiveContainer("diff");

    const editor = this.ensureDiffEditor();

    this.disposeModifiedListener();
    // DiffEditorWidget から model を外す前に TextModel を dispose すると
    // "TextModel got disposed before DiffEditorWidget model got reset" になる。
    const previousOriginal = this.originalModel;
    const previousModified = this.modifiedModel;
    editor.setModel(null);
    previousOriginal?.dispose();
    previousModified?.dispose();

    this.originalModel = monaco.editor.createModel(
      original.text,
      opts?.languageId ?? languageFromPath(original.path),
    );
    this.modifiedModel = monaco.editor.createModel(
      modified.text,
      opts?.languageId ?? languageFromPath(modified.path),
    );

    editor.setModel({
      original: this.originalModel,
      modified: this.modifiedModel,
    });

    editor.updateOptions({
      ignoreTrimWhitespace: opts?.ignoreTrimWhitespace ?? false,
      renderSideBySide: this.sideBySide,
      // [差分] モードは「変更箇所だけ」を見せる hunk 表示（hideUnchangedRegions.enabled: true）。
      // [全文] モードは同じ diff を折りたたまずに全展開する（enabled: false）。
      // どちらも表示している内容自体は diff（差分ハイライト付き）のままで、生ファイル表示ではない。
      // ※ hunk 単位の STAGING（git add -p 相当）は別機能。ここは表示の折りたたみのみで、
      //   部分ステージには backend 側の `git apply --cached` 対応が別途必要（DiffToolbar.tsx 参照）。
      hideUnchangedRegions: { enabled: opts?.hideUnchangedRegions ?? true },
    });

    // original は常に読み取り専用。modified は editableModified の時だけ編集可。
    editor.getOriginalEditor().updateOptions({ readOnly: true });
    editor.getModifiedEditor().updateOptions({
      readOnly: !(opts?.editableModified ?? false),
    });

    // 空白可視化（指定時のみ）。両子エディタへ適用する（diff editor 本体経由では
    // 子に伝播しない options があるため）。
    if (opts?.renderWhitespace) {
      const wsOpts: monaco.editor.IEditorOptions = { renderWhitespace: opts.renderWhitespace };
      editor.getOriginalEditor().updateOptions(wsOpts);
      editor.getModifiedEditor().updateOptions(wsOpts);
    }

    // autoHeight（オプトイン）: 末尾余白を消し、wheel を親に解放する。子エディタへ直接
    // 適用する（IDiffEditorOptions 経由では scrollbar 等が子に伝播しないため）。
    if (opts?.autoHeight) {
      const autoOpts: monaco.editor.IEditorOptions = {
        scrollBeyondLastLine: false,
        scrollbar: { alwaysConsumeMouseWheel: false },
      };
      editor.getOriginalEditor().updateOptions(autoOpts);
      editor.getModifiedEditor().updateOptions(autoOpts);
    }

    this.wireModifiedChangeListener();
    // モデルを張り替えたので、競合ハイライトが有効なら貼り直す。
    this.rewireConflictHighlight();
  }

  /**
   * マージ競合マーカー（<<<<<<< / ======= / >>>>>>>）の行ハイライトを modified 側
   * エディタに付ける/外す。編集で内容が変わるたびに自動で再計算する（competition ファイルを
   * Monaco で手編集するとき用）。マーカーが無ければ何も描かない。
   */
  setConflictHighlight(enabled: boolean): void {
    this.conflictHighlight = enabled;
    this.rewireConflictHighlight();
  }

  private rewireConflictHighlight(): void {
    this.conflictChangeListener?.dispose();
    this.conflictChangeListener = null;

    if (!this.conflictHighlight || !this.diffEditor || !this.modifiedModel) {
      this.conflictDecorations?.clear();
      this.conflictDecorations = null;
      return;
    }
    const model = this.modifiedModel;
    this.applyConflictDecorations();
    this.conflictChangeListener = model.onDidChangeContent(() => this.applyConflictDecorations());
  }

  private applyConflictDecorations(): void {
    const editor = this.diffEditor?.getModifiedEditor();
    const model = this.modifiedModel;
    if (!editor || !model) return;
    const decos: monaco.editor.IModelDeltaDecoration[] = parseConflictLines(model.getValue()).map(
      (e) => ({
        range: new monaco.Range(e.line, 1, e.line, 1),
        options: {
          isWholeLine: true,
          className:
            e.kind === "ours"
              ? "conflict-ours-line"
              : e.kind === "theirs"
                ? "conflict-theirs-line"
                : "conflict-marker-line",
        },
      }),
    );
    if (!this.conflictDecorations) {
      this.conflictDecorations = editor.createDecorationsCollection(decos);
    } else {
      this.conflictDecorations.set(decos);
    }
  }

  /** 現在 showFile() で表示中のスタンドアロンエディタの内容（軽量編集モーダルの保存用）。 */
  getFileValue(): string {
    return this.standaloneEditor?.getValue() ?? "";
  }

  /**
   * エディタにキーボードフォーカスを移す。
   *
   * Monaco の Ctrl+F（検索ウィジェット）はエディタがフォーカスされていないと効かず、
   * 「ファイルを開いた直後に Ctrl+F を押しても何も起きない」ことが多かった。
   * ファイルを開いた側から明示的に呼べるようにしておく。
   *
   * 単一ファイル表示なら standaloneEditor、差分表示なら modified 側（新しい方＝
   * 通常見たい方）にフォーカスする。未マウント/未表示なら何もしない（安全側）。
   */
  focus(): void {
    if (this.standaloneEditor) {
      this.standaloneEditor.focus();
      return;
    }
    this.diffEditor?.getModifiedEditor().focus();
  }

  /**
   * 指定行（1 始まり）を画面中央に出し、カーソルをその行頭に置く。
   * ファイル内容検索（Ctrl+Shift+F）のヒットを開いたときのジャンプ用。
   * 表示中でない/範囲外なら Monaco 側が無視するので、呼び側での境界チェックは不要。
   */
  revealLine(line: number): void {
    const editor = this.standaloneEditor ?? this.diffEditor?.getModifiedEditor();
    if (!editor) return;
    const target = Math.max(1, Math.floor(line));
    editor.revealLineInCenter(target);
    editor.setPosition({ lineNumber: target, column: 1 });
  }

  /**
   * 現在のカーソル行（1 始まり）。未表示なら null。
   * 閲覧履歴（マウスの戻る/進む）で、離れたときの行に復帰させるために使う。
   */
  getCursorLine(): number | null {
    const editor = this.standaloneEditor ?? this.diffEditor?.getModifiedEditor();
    return editor?.getPosition()?.lineNumber ?? null;
  }

  getSelection(): monaco.ISelection | null {
    const editor = this.standaloneEditor ?? this.diffEditor?.getModifiedEditor();
    return editor?.getSelection() ?? null;
  }

  setSelection(selection: monaco.ISelection): void {
    const editor = this.standaloneEditor ?? this.diffEditor?.getModifiedEditor();
    if (!editor?.getModel()) return;
    editor.setSelection(selection);
    const position = editor.getPosition();
    if (position) editor.revealPositionInCenterIfOutsideViewport(position);
  }

  /**
   * 指定行（1 始まり）を行全体の背景色で強調する。`null` で解除。
   *
   * 検索結果のプレビューで「どの行に当たったのか」を目で追えるようにするため。
   * カーソル位置（revealLine）だけだと、プレビューはフォーカスを持たないので
   * 現在行のハイライトが出ず、どこが該当行か分からなかった。
   */
  highlightLine(line: number | null): void {
    const editor = this.standaloneEditor ?? this.diffEditor?.getModifiedEditor();
    if (!editor) return;

    if (line === null) {
      this.lineHighlight?.clear();
      return;
    }
    const target = Math.max(1, Math.floor(line));
    const decos: monaco.editor.IModelDeltaDecoration[] = [
      {
        range: new monaco.Range(target, 1, target, 1),
        options: {
          isWholeLine: true,
          className: "astrolabe-hit-line",
          // 縦スクロールバー上にも位置を出して、長いファイルでも当たりが見える。
          overviewRuler: {
            color: "rgba(250, 204, 21, 0.8)",
            position: monaco.editor.OverviewRulerLane.Center,
          },
        },
      },
    ];
    if (!this.lineHighlight) {
      this.lineHighlight = editor.createDecorationsCollection(decos);
    } else {
      this.lineHighlight.set(decos);
    }
  }

  /**
   * 現在 showDiff({ editableModified: true }) で編集中の modified 側エディタの内容
   * （差分エディタ版の編集モーダルの保存用）。モデルがなければ null。
   */
  getModifiedValue(): string | null {
    return this.diffEditor?.getModifiedEditor().getModel()?.getValue() ?? null;
  }

  onModifiedChange(cb: (text: string) => void): void {
    this.modifiedChangeCb = cb;
    this.wireModifiedChangeListener();
  }

  /** インライン(unified) ↔ サイドバイサイド表示の切り替え。diff 表示中でなくても値は保持され、次の showDiff に反映される。 */
  setSideBySide(sideBySide: boolean): void {
    this.sideBySide = sideBySide;
    this.diffEditor?.updateOptions({ renderSideBySide: sideBySide });
  }

  /**
   * 表示中の file/diff を消してプレースホルダ文言だけを出す。選択が無効になった
   * （ディレクトリを選んだ・差分取得に失敗した・未選択に戻った）ときに、直前の
   * ファイルの差分を残さない（stale 表示を防ぐ）ために UI 層から呼ぶ。
   */
  showEmpty(message: string): void {
    this.assertMounted();
    this.showPlaceholder(message);
  }

  /** 現在このサーフェスが表示しているものの種類（UI 層のデバッグ/条件表示向け）。 */
  getMode(): Mode {
    return this.mode;
  }

  /** hunk ナビゲータからのクリックで modified 側の該当行を中央にスクロールする（任意機能）。 */
  revealModifiedLine(lineNumber: number): void {
    this.diffEditor?.getModifiedEditor().revealLineInCenter(lineNumber);
  }

  /**
   * modified 側エディタのグリフマージンに、hunk 単位ステージ用のマーカーを置く。
   * `lines` は各 hunk の「最初の変更行」（modified 側 1-based 行番号）の配列。
   * クリックは onGlyphClick() のコールバックへ届く（行番号 → hunk の対応付けは呼び出し側）。
   *
   * 空配列や diff 未表示ではマーカーを消す。showDiff() で model を張り替えるたびに
   * 呼び直す想定（古い model のデコレーションは破棄され、現 model に付け直す）。
   */
  setHunkGlyphs(_lines: number[]): void {
    // 古いコレクションは必ず作り直す（showDiff で model が入れ替わると古い
    // デコレーション ID は無効になるため、毎回まっさらから貼り直すのが安全）。
    this.hunkGlyphs?.clear();
    this.hunkGlyphs = null;

    // ⚠️ glyph margin による hunk「＋」マーカーは一旦無効化。Monaco の inline diff では
    // glyph margin が「左右の行番号の間」に描画され、ユーザーの求める最左カラムに出ず
    // 邪魔になるため（画像 #52）。左端カラムへのチェックボックス配置は再設計中。
  }

  /**
   * modified 側エディタのグリフマージン・マーカーのクリックを購読する。
   * コールバックにはクリックされた行番号（modified 側 1-based）が渡る。
   * diff editor は遅延生成のため、生成時（ensureDiffEditor）に購読を張り直す。
   */
  onGlyphClick(cb: (lineNumber: number) => void): void {
    this.glyphClickCb = cb;
    this.wireGlyphClick();
  }

  private wireGlyphClick(): void {
    this.glyphClickListener?.dispose();
    this.glyphClickListener = null;

    const editor = this.diffEditor?.getModifiedEditor();
    if (!editor || !this.glyphClickCb) return;
    const cb = this.glyphClickCb;

    this.glyphClickListener = editor.onMouseDown((e) => {
      if (
        e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN &&
        e.target.position
      ) {
        cb(e.target.position.lineNumber);
      }
    });
  }

  /**
   * autoHeight モード用: 左右エディタの content 高さ（px）の最大値。
   * diff 未表示（diffEditor 未生成）なら 0。
   */
  getContentHeight(): number {
    if (!this.diffEditor) return 0;
    return Math.max(
      this.diffEditor.getOriginalEditor().getContentHeight(),
      this.diffEditor.getModifiedEditor().getContentHeight(),
    );
  }

  /**
   * autoHeight モード用: 左右エディタの content サイズ変化を購読する。
   * 返り値の dispose() で両方のリスナーを解除する。diff 未表示なら no-op。
   */
  onContentSizeChange(cb: () => void): monaco.IDisposable {
    if (!this.diffEditor) return { dispose() {} };
    const listeners = [
      this.diffEditor.getOriginalEditor().onDidContentSizeChange(() => cb()),
      this.diffEditor.getModifiedEditor().onDidContentSizeChange(() => cb()),
    ];
    return { dispose: () => listeners.forEach((l) => l.dispose()) };
  }

  // ── internal ─────────────────────────────────────────────────────

  private assertMounted(): void {
    if (!this.root) {
      throw new Error("MonacoDiffSurface: mount(el) must be called first");
    }
  }

  private setActiveContainer(mode: "file" | "diff"): void {
    this.mode = mode;
    if (this.fileContainer) this.fileContainer.style.display = mode === "file" ? "block" : "none";
    if (this.diffContainer) this.diffContainer.style.display = mode === "diff" ? "block" : "none";
    if (this.placeholderEl) this.placeholderEl.style.display = "none";
  }

  private showPlaceholder(message: string): void {
    this.mode = "placeholder";
    if (this.fileContainer) this.fileContainer.style.display = "none";
    if (this.diffContainer) this.diffContainer.style.display = "none";
    if (this.placeholderEl) {
      this.placeholderEl.style.display = "flex";
      this.placeholderEl.textContent = message;
    }
  }

  private ensureStandaloneEditor(): monaco.editor.IStandaloneCodeEditor {
    if (!this.standaloneEditor) {
      if (!this.fileContainer) {
        throw new Error("MonacoDiffSurface: mount(el) must be called first");
      }
      this.standaloneEditor = monaco.editor.create(this.fileContainer, {
        automaticLayout: true,
        readOnly: true,
        theme: currentTheme,
        scrollBeyondLastColumn: 0,
        ...toStandaloneMonacoOptions(editorOptions),
      });
      liveStandaloneEditors.add(this.standaloneEditor);
    }
    return this.standaloneEditor;
  }

  private ensureDiffEditor(): monaco.editor.IStandaloneDiffEditor {
    if (!this.diffEditor) {
      if (!this.diffContainer) {
        throw new Error("MonacoDiffSurface: mount(el) must be called first");
      }
      this.diffEditor = monaco.editor.createDiffEditor(this.diffContainer, {
        automaticLayout: true,
        renderSideBySide: this.sideBySide,
        theme: currentTheme,
        scrollBeyondLastColumn: 0,
        fontSize: editorOptions.fontSize,
        wordWrap: editorOptions.wordWrap,
        minimap: { enabled: editorOptions.minimap },
        // Monaco 標準の revert 矢印を無効化（バッファのみ書き換わり紛らわしい上に
        // マージン領域を食う）。差分の取り消しはハンク[破棄]/ファイル右クリック[破棄]で行う。
        renderMarginRevertIcon: false,
        // 行番号とコードの間に出る Monaco 標準の +/- 差分インジケータを消す（邪魔なので）。
        renderIndicators: false,
      });
      liveDiffEditors.add(this.diffEditor);
      // tabSize / minimap は IGlobalEditorOptions 経由（＝ diff editor 本体の options）でなく
      // 左右の子エディタに個別適用する必要がある。特に minimap は diff editor 本体の
      // construction options に渡しても子エディタへ伝播せず、設定 OFF でも差分表示で
      // ミニマップが出続けてしまう。作成直後に両子エディタへ明示適用する。
      const childInitOpts: monaco.editor.IEditorOptions &
        monaco.editor.IGlobalEditorOptions = {
        tabSize: editorOptions.tabSize,
        minimap: { enabled: editorOptions.minimap },
      };
      this.diffEditor.getOriginalEditor().updateOptions(childInitOpts);
      // glyphMargin は無効（true にすると行番号の間に空カラムの無駄幅が残る。画像 #53）。
      // hunk/行ステージのチェックボックス列は別途 gutter 再設計で戻す。
      this.diffEditor.getModifiedEditor().updateOptions({
        ...childInitOpts,
        glyphMargin: false,
      });
      // onGlyphClick() が既に登録済みなら、diff editor 生成のこのタイミングで購読を張る
      //（diff editor は showDiff まで遅延生成されるため）。
      this.wireGlyphClick();
    }
    return this.diffEditor;
  }

  private wireModifiedChangeListener(): void {
    this.disposeModifiedListener();
    if (!this.modifiedChangeCb || !this.modifiedModel) return;
    const cb = this.modifiedChangeCb;
    const model = this.modifiedModel;
    this.modifiedChangeListener = model.onDidChangeContent(() => {
      cb(model.getValue());
    });
  }

  private disposeModifiedListener(): void {
    this.modifiedChangeListener?.dispose();
    this.modifiedChangeListener = null;
  }
}

// ── helpers ──────────────────────────────────────────────────────

function isUnavailable(file: FileContent): boolean {
  return file.omitted === true || file.isBinary;
}

function placeholderMessage(file: FileContent): string {
  if (file.isBinary) return tr("monacoDiffSurface.cannotDisplayBinaryFile", file.path);
  if (file.omitted) return tr("monacoDiffSurface.skippedReadingContentBecauseTheFile", file.path);
  return tr("monacoDiffSurface.cannotDisplayContent", file.path);
}

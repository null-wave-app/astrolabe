import { tr } from "../../lib/i18n";
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { useAppStore } from "../../store/app";
import { TextDiffSurfaceView, useFileContentOrEmpty } from "./DiffSurfaceView";
import type { DiffTextSurfaceComponent } from "./diffRouting";
import type { DiffTarget } from "./diffTarget";
import { computeHtmlDiffGutters, type GutterBar, type GutterBarKind } from "./htmlDiffGutter";
import {
  coalesceToBlocks,
  containerModifiedPaths,
  diffHtmlTrees,
  findMatchedAnchorPaths,
  isTextTarget,
  planRemovedMarkers,
  pruneContainerModified,
  resolveNodePath,
  stripTextTarget,
  textTargetPath,
  type NodePath,
  type RemovedMarker,
} from "./htmlTreeDiff";
import {
  anchorScrollTop,
  computeSpacerPlacements,
  resolveSyncPlan,
  selectAnchorPaths,
  type AnchorOffset,
  type ScrollSettings,
} from "./scrollAnchor";
import {
  isVisibleBox,
  overlayBoxStyle,
  toDocumentRect,
  OVERLAY_ATTR,
  OVERLAY_TAG,
  type OverlayKind,
} from "./overlayBox";
import {
  getAnchorSync,
  getScrollLink,
  getSpacer,
  setAnchorSync,
  setScrollLink,
  setSpacer,
} from "../../lib/htmlPreviewPrefs";

type Mode = "text" | "preview";
/** プレビューの「通常」表示 と 実験的な「差分オーバーレイ」表示の切り替え(local state)。
 * アプリ全体の diffViewMode(Inline/SideBySide)とは直交する別軸なので、別の state で持つ。 */
type OverlayMode = "normal" | "overlay";

const NOTE = "flex flex-1 items-center justify-center p-4 text-xs opacity-70";
const TAG =
  "pointer-events-none absolute z-10 rounded bg-base-100/85 px-1.5 py-0.5 text-[10px] font-medium shadow";

/** 差分ガターのバー色。green/red/amber を明示的に固定する(daisyUI の
 * success/error/warning はテーマ remap されうるため diff の意味と色をテーマ非依存にする)。
 * 「近似の目安」であることを見た目でも伝えるため、不透明度を落として控えめにする
 * (精密なピクセル差分だと誤解されないように)。 */
const GUTTER_BAR_CLASS: Record<GutterBarKind, string> = {
  added: "bg-green-500/60",
  removed: "bg-red-500/60",
  modified: "bg-amber-500/60",
};

/** レンダリング後のレイアウトとは対応しない「近似の目安」であることを明示するツールチップ。
 * ソース HTML を行単位で diff した結果を [0,1] の割合にマッピングしただけなので、
 * 実際に描画された位置とバーの位置は一致しない(前提: HtmlPreviewView の設計メモ参照)。 */
const GUTTER_HINT =
  tr("htmlPreviewView.approximateChangeRangeEstimatedFromLine");

/**
 * srcDoc で HTML 文字列をそのまま流し込む、サンドボックスされた iframe。
 * 既定は sandbox="" (トークン無し) = スクリプト不可・フォーム不可・トップナビゲーション不可・
 * ポップアップ不可・same-origin も与えない(不透明オリジン)。CSS/画像等の見た目の
 * レンダリングだけは効くので、MediaDiffView の画像プレビューと同じ「隔離された見た目比較」
 * が安全に実現できる(ページ自身の CSS がアプリの chrome に漏れることもない)。
 *
 * SideBySide のスクロール同期だけは例外で、`sandbox="allow-same-origin"` を渡す
 * (HtmlSideBySide 参照)。`allow-scripts` は付けないので、ページ内の <script> や
 * インラインイベントハンドラは相変わらず一切実行されない(スクリプト実行フラグは
 * allow-same-origin と独立)。allow-same-origin が変えるのは「iframe の実効オリジン」
 * だけで、これにより親側の JS から contentDocument/contentWindow に same-origin
 * アクセスできるようになる(scrollTop 等を読み書きするため)。トレードオフ:
 * allow-scripts と同時に付けると sandbox 回避の定番パターンになるため危険だが、
 * ここでは allow-scriptsを付けない限り安全(将来 allow-scripts を足すときは
 * このコメントごと見直すこと)。
 */
const Frame = forwardRef<
  HTMLIFrameElement,
  { html: string; title: string; sandbox?: string; onLoad?: () => void }
>(function Frame({ html, title, sandbox = "", onLoad }, ref) {
  return (
    <iframe
      ref={ref}
      title={title}
      sandbox={sandbox}
      srcDoc={html}
      onLoad={onLoad}
      className="h-full w-full flex-1 border-0 bg-white"
    />
  );
});

/** 変更前 / 変更後 の小さいラベル(MediaDiffView と同じ見た目)。 */
function Label({ text, className }: { text: string; className: string }) {
  return <span className={`${TAG} ${className}`}>{text}</span>;
}

/**
 * 差分ガター: サンドボックスされた iframe の中身には触れず、その外側に確保した
 * 細い列に変更範囲を赤(削除)/緑(追加)/amber(変更)のバーとして描く。あくまで
 * 「だいたいこのあたり」の目安であって、レンダリング後の実際の位置とは対応しない近似
 * (GUTTER_HINT 参照)。バーの不透明度を落とし、列も細くして「精密な差分ではない」ことを
 * 視覚的にも控えめに伝える(demote)。
 */
function DiffGutter({ bars }: { bars: GutterBar[] }) {
  return (
    <div
      className="relative w-1.5 shrink-0 self-stretch bg-base-200/70"
      title={GUTTER_HINT}
      aria-hidden="true"
    >
      {bars.map((b, i) => (
        <div
          key={i}
          className={`absolute inset-x-0 rounded-sm ${GUTTER_BAR_CLASS[b.kind]}`}
          style={{
            top: `${b.startFrac * 100}%`,
            height: `${(b.endFrac - b.startFrac) * 100}%`,
            minHeight: "3px",
          }}
        />
      ))}
    </div>
  );
}

const OVERLAY_LABEL: Record<OverlayKind, string> = { add: tr("status.added"), remove: tr("status.deleted") };

/** iframe doc から、以前このモジュールが注入したオーバーレイ box を全て取り除く(冪等)。 */
function removeInjectedOverlay(doc: Document | null | undefined) {
  doc?.querySelectorAll(`[${OVERLAY_ATTR}]`).forEach((el) => el.remove());
}

/** resolved が prev と(順序込みで)同じか。無駄な setState を避けるための比較。 */
function samePaths(a: NodePath[], b: NodePath[]): boolean {
  return a.length === b.length && a.every((p, i) => p === b[i]);
}

/**
 * 【新方式】差分オーバーレイ box を「iframe の外(parent)」ではなく「iframe の
 * contentDocument.body の中」へ注入する。same-origin(sandbox="allow-same-origin")なので
 * 親 JS から contentDocument を書ける。box は position:absolute + ドキュメント座標
 * (getBoundingClientRect + scrollingElement のスクロール量)で貼るので、中身と一緒に
 * スクロールする → ビューポート外の間引きもスクロール再計算も不要(旧方式の空 box バグの解消)。
 *
 * - box は custom tag(OVERLAY_TAG)+ data 属性(OVERLAY_ATTR)。実タグと衝突しないので
 *   resolveNodePath の兄弟インデックスを壊さない。再注入/クリーンアップ時は属性で一括除去。
 * - 色/枠はインライン style(app CSS は iframe doc に効かない)。pointer-events:none なので
 *   iframe のスクロールやホバーを妨げない(旧 Fix C のホイール転送は不要になり撤去)。
 * - ホバー詳細は box の title 属性(iframe 内なので daisyUI tooltip は使えない)。
 * - 再計算トリガ: load / recomputeKey(spacer・削除マーカー注入後)/ ResizeObserver
 *   (body・documentElement の高さ変化=画像フォント遅延ロード等)/ window resize。
 *   スクロールリスナーは不要(box が中身と一緒に動くため)。
 * - 返り値: 実際に box を貼れた path(ドキュメント順)。◀▶ ジャンプの対象一覧に使う。
 */
function useInjectedOverlay(
  frameRef: RefObject<HTMLIFrameElement | null>,
  paths: NodePath[] | null,
  kind: OverlayKind,
  active: boolean,
  loaded: boolean,
  recomputeKey = 0,
): { resolved: NodePath[]; diag: string } {
  const [resolvedPaths, setResolvedPaths] = useState<NodePath[]>([]);
  // 【診断】注入が 0 個になったときの内訳(未解決/root除外/0サイズ)を人間可読で保持する。
  // TODO(diag): 原因特定後に撤去。
  const [diag, setDiag] = useState("");

  useEffect(() => {
    const doc0 = frameRef.current?.contentDocument;
    if (!active || !loaded || !paths || !doc0 || !doc0.body) {
      removeInjectedOverlay(doc0);
      setResolvedPaths((prev) => (prev.length ? [] : prev));
      return;
    }

    const inject = () => {
      const doc = frameRef.current?.contentDocument;
      if (!doc || !doc.body) return;
      // まず前回分を除去してから測る(box は out-of-flow なので測定に影響しないが、
      // 冪等・クリーンな状態を保つ)。
      removeInjectedOverlay(doc);
      const scroller = doc.scrollingElement;
      const scrollTop = scroller?.scrollTop ?? 0;
      const scrollLeft = scroller?.scrollLeft ?? 0;
      const resolved: NodePath[] = [];
      const notes: string[] = []; // 診断: 各パスの処理結果
      const frag = doc.createDocumentFragment();
      // viewport 相対 rect → ドキュメント座標の box を1つ frag に足す(共通処理)。
      const pushBox = (r: DOMRect, title: string): boolean => {
        const viewportRect = { top: r.top, left: r.left, width: r.width, height: r.height };
        if (!isVisibleBox(viewportRect)) return false; // 0 サイズは除外(画面外は貼る)
        const docRect = toDocumentRect(viewportRect, scrollTop, scrollLeft);
        const box = doc.createElement(OVERLAY_TAG);
        box.setAttribute(OVERLAY_ATTR, "1");
        box.setAttribute("title", title);
        box.setAttribute("style", overlayBoxStyle(kind, docRect));
        frag.appendChild(box);
        return true;
      };
      for (const rawPath of paths) {
        // text:: 接頭辞 = 要素全体ではなく、その要素の「直下テキストノード」を Range で囲む。
        const textMode = isTextTarget(rawPath);
        const path = stripTextTarget(rawPath);
        const el = resolveNodePath(doc, path);
        if (!el) {
          notes.push(tr("htmlPreviewView.unresolved", path));
          continue;
        }
        const tag = el.tagName.toLowerCase();
        if (textMode) {
          // 直下テキストノードごとに Range 実測で箱を作る。空白のみのノードは 0px で自然に
          // 除外され、実文言(例: <body> 直下の "Copyright ...")だけに箱が付く。ルート級
          // (html/body)でもテキストランは全面矩形にならないので除外しない。
          let drew = 0;
          for (const node of Array.from(el.childNodes)) {
            if (node.nodeType !== 3 /* TEXT_NODE */) continue;
            if (!(node.textContent ?? "").trim()) continue;
            const range = doc.createRange();
            range.selectNodeContents(node);
            if (pushBox(range.getBoundingClientRect(), tr("htmlPreviewView.textDirectlyUnder", tag, OVERLAY_LABEL[kind]))) {
              drew++;
            }
          }
          if (drew > 0) resolved.push(rawPath);
          else notes.push(`${tag}=text0px`);
          continue;
        }
        if (tag === "html" || tag === "body") {
          notes.push(tr("htmlPreviewView.excludeRoot", tag));
          continue; // ルート級は全面矩形になるので除外
        }
        if (pushBox(el.getBoundingClientRect(), `<${tag}> ・ ${OVERLAY_LABEL[kind]}`)) {
          resolved.push(rawPath);
        } else {
          const r = el.getBoundingClientRect();
          notes.push(`${tag}=0px(${Math.round(r.width)}x${Math.round(r.height)})`);
        }
      }
      doc.body.appendChild(frag);
      setResolvedPaths((prev) => (samePaths(prev, resolved) ? prev : resolved));
      setDiag(resolved.length === 0 ? notes.slice(0, 3).join(" / ") : "");
    };

    // 即時 + 次フレーム(onLoad 直後はレイアウト未確定で 0 サイズになりがち)。
    inject();
    const raf = requestAnimationFrame(inject);

    // iframe 内コンテンツの高さ変化を拾って貼り直す。注入する box は out-of-flow かつ
    // 既存要素に重なる位置なので body/documentElement の content-box を変えず、
    // ResizeObserver の無限ループにはならない。
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => inject());
      if (doc0.body) ro.observe(doc0.body);
      if (doc0.documentElement) ro.observe(doc0.documentElement);
    }
    const onResize = () => inject();
    window.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
      removeInjectedOverlay(frameRef.current?.contentDocument);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- frameRef は ref なので依存不要
  }, [frameRef, paths, kind, active, loaded, recomputeKey]);

  return { resolved: resolvedPaths, diag };
}

/**
 * 差分オーバーレイの見せる側: box 自体は useInjectedOverlay が iframe doc 内へ注入するので、
 * ここでは parent 側に ◀ N/M ▶ ジャンプコントロールだけを出す(該当が0件なら出さない)。
 * ジャンプは対象要素へ `scrollIntoView({ block: "center" })`(same-origin なので親から呼べる)。
 * frame を包む親要素が position:relative であることが前提(コントロールの絶対配置の基準)。
 */
function OverlayHost({
  frameRef,
  paths,
  kind,
  active,
  loaded,
  recomputeKey = 0,
}: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** この呼び出しで描くノードパス群。旧ペインなら removed∪modified、新ペインなら
   * added∪modified(kind と対応させて呼び出し側が渡す。HtmlPreviewView 参照)。 */
  paths: NodePath[] | null;
  kind: OverlayKind;
  active: boolean;
  loaded: boolean;
  /** 注入(spacer/マーカー)後に最終 DOM で測り直すための再計算トリガ。 */
  recomputeKey?: number;
}) {
  const { resolved, diag } = useInjectedOverlay(frameRef, paths, kind, active, loaded, recomputeKey);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex(0);
  }, [paths]);

  if (!active) return null;

  // 【診断】tree-diff の対象パス数(paths)に対し、実際に iframe doc へ box を注入できた数
  // (resolved)を常時表示する。両者の乖離が「箱が出ない」の切り分けになる:
  //  - paths=0        → そもそも差分ノードが渡っていない(coalesce/上流の問題)
  //  - paths>0 resolved=0 → resolveNodePath 失敗 or 全て 0 サイズ/head 内(注入経路の問題)
  //  - resolved>0 なのに見えない → 座標/重なり(描画側の問題)
  // TODO(diag): 原因特定後に撤去する一時 UI。
  const target = paths?.length ?? 0;
  if (resolved.length === 0) {
    return (
      <div className="pointer-events-none absolute bottom-2 right-2 z-20 max-w-[90%] truncate rounded bg-base-100/90 px-1.5 py-0.5 text-[10px] shadow">
        {tr("htmlPreviewView.frame0")}{target}
        {diag && <span className="ml-1 opacity-70">· {diag}</span>}
      </div>
    );
  }

  const shown = Math.min(activeIndex, resolved.length - 1);
  const jump = (delta: number) => {
    const next = (shown + delta + resolved.length) % resolved.length;
    setActiveIndex(next);
    const doc = frameRef.current?.contentDocument;
    // resolved には text:: 付き(直下テキスト)ターゲットも混ざるので素のパスへ戻して解決。
    const el = doc ? resolveNodePath(doc, stripTextTarget(resolved[next])) : null;
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  return (
    <div className="pointer-events-auto absolute bottom-2 right-2 z-20 flex items-center gap-1 rounded bg-base-100/90 px-1.5 py-0.5 text-[10px] shadow">
      <button
        type="button"
        className="btn btn-ghost btn-xs px-1"
        onClick={() => jump(-1)}
        aria-label={tr("htmlPreviewView.previousChange")}
      >
        ◀
      </button>
      <span title={tr("htmlPreviewView.drawBox", resolved.length, target)}>
        {shown + 1}/{resolved.length}
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-xs px-1"
        onClick={() => jump(1)}
        aria-label={tr("htmlPreviewView.nextChange")}
      >
        ▶
      </button>
    </div>
  );
}

/**
 * ブリンクモード(diffViewMode === "inline" のときの見せ方): 変更前/変更後を「同じ位置」に
 * 表示し、‹変更前› ‹変更後› のトグルで瞬時に切り替える。レンダリング後の高さが
 * 旧/新で違っても破綻しない、数少ない「正確な」HTML 比較手段(同一ビューポートを
 * 点滅させるだけなので、高さのズレによる位置ズレが原理的に起きない)。これを
 * プレビューの主操作として一番目立つ場所に置く(上部の 変更前/変更後 トグル)。
 * クリック / Space / ←→ でも切り替えられる。
 *
 * 追加/削除ファイルで片側が存在しない場合(originalPresent/modifiedPresent が false)は、
 * その側に切り替えたときに iframe を出さず「（変更前なし）」「（変更後なし）」の
 * プレースホルダを出す(useFileContentOrEmpty が返す空文字列をそのまま iframe に
 * 流し込むと「空白ページ」に見えて存在しないのか空なのか区別できないため、
 * DiffSurfaceView の null-ref→空 という約束を UI 上でも明示的に表現する)。
 *
 * 差分オーバーレイ(実験的)は、1画面しか見えないブリンクの特性に合わせて「最小の
 * 囲みブロック」単位で重ね描きする(coalesceToBlocks 済みのパス集合を呼び出し側
 * =HtmlPreviewView から受け取る、ノード単位だと数が多すぎて見づらいため)。
 * 変更前を表示中は赤(削除 = removed∪modified を旧側で解決)、変更後を表示中は
 * 緑(追加 = added∪modified を新側で解決)。旧/新どちらの iframe も
 * sandbox="allow-same-origin"(allow-scripts 無し)を常時付与し、contentDocument へ
 * same-origin アクセスして重ね描き位置を取れるようにする。
 */
function Blink({
  before,
  after,
  originalPresent,
  modifiedPresent,
  oldBars,
  newBars,
  overlayActive,
  oldBlockPaths,
  newBlockPaths,
}: {
  before: string;
  after: string;
  originalPresent: boolean;
  modifiedPresent: boolean;
  oldBars: GutterBar[];
  newBars: GutterBar[];
  /** 差分オーバーレイ(実験的)が ON か。 */
  overlayActive: boolean;
  /** coalesceToBlocks(removed∪modified) 済みのパス集合。変更前表示中に赤で重ね描き。 */
  oldBlockPaths: NodePath[] | null;
  /** coalesceToBlocks(added∪modified) 済みのパス集合。変更後表示中に緑で重ね描き。 */
  newBlockPaths: NodePath[] | null;
}) {
  const [showNew, setShowNew] = useState(true);
  const toggle = useCallback(() => setShowNew((v) => !v), []);
  const present = showNew ? modifiedPresent : originalPresent;
  const beforeFrameRef = useRef<HTMLIFrameElement | null>(null);
  const afterFrameRef = useRef<HTMLIFrameElement | null>(null);
  const [beforeLoaded, setBeforeLoaded] = useState(false);
  const [afterLoaded, setAfterLoaded] = useState(false);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-center gap-2 border-b border-base-300 bg-base-100 p-1.5">
        <div className="join" role="group" aria-label={tr("htmlPreviewView.toggleBeforeAfterChanges")}>
          <button
            type="button"
            aria-pressed={!showNew}
            className={`join-item btn btn-sm ${!showNew ? "btn-error text-error-content" : "btn-ghost border border-base-300"}`}
            onClick={() => setShowNew(false)}
          >
            {tr("htmlPreviewView.before")}
          </button>
          <button
            type="button"
            aria-pressed={showNew}
            className={`join-item btn btn-sm ${showNew ? "btn-success text-success-content" : "btn-ghost border border-base-300"}`}
            onClick={() => setShowNew(true)}
          >
            {tr("htmlPreviewView.after")}
          </button>
        </div>
        <span className="text-[10px] opacity-60">{tr("htmlPreviewView.youCanAlsoToggleWithClick")}</span>
      </div>
      <div
        className="relative flex min-h-0 flex-1 flex-row overflow-hidden outline-none"
        tabIndex={0}
        role="button"
        aria-label={tr("htmlPreviewView.toggleBeforeAfter")}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <DiffGutter bars={showNew ? newBars : oldBars} />
        <div className="relative min-h-0 flex-1">
          {present ? (
            <>
              {/* 両方 mount して表示だけ切替(存在する側だけ)。再読み込みなしで瞬時にトグルする。
                  どちらも allow-same-origin(allow-scripts 無し)を常時付与する: 差分
                  オーバーレイが contentDocument を same-origin で読んで
                  getBoundingClientRect() するため(HtmlSideBySide と同じ安全な組み合わせ、
                  上部の Frame コメント参照)。 */}
              {originalPresent && (
                <div className={`absolute inset-0 ${showNew ? "hidden" : "block"}`}>
                  <Frame
                    ref={beforeFrameRef}
                    html={before}
                    title={tr("htmlPreviewView.before")}
                    sandbox="allow-same-origin"
                    onLoad={() => setBeforeLoaded(true)}
                  />
                  <OverlayHost
                    frameRef={beforeFrameRef}
                    paths={oldBlockPaths}
                    kind="remove"
                    active={overlayActive && !showNew}
                    loaded={beforeLoaded}
                  />
                </div>
              )}
              {modifiedPresent && (
                <div className={`absolute inset-0 ${showNew ? "block" : "hidden"}`}>
                  <Frame
                    ref={afterFrameRef}
                    html={after}
                    title={tr("htmlPreviewView.after")}
                    sandbox="allow-same-origin"
                    onLoad={() => setAfterLoaded(true)}
                  />
                  <OverlayHost
                    frameRef={afterFrameRef}
                    paths={newBlockPaths}
                    kind="add"
                    active={overlayActive && showNew}
                    loaded={afterLoaded}
                  />
                </div>
              )}
            </>
          ) : (
            <div className={NOTE}>{showNew ? tr("htmlPreviewView.noAfterVersion") : tr("htmlPreviewView.noBeforeVersion")}</div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * オーバーレイ ON の Inline = 「マージ表示」。ブリンク(前/後の切替)はやめ、1画面に
 * 追加(緑)と削除(赤)を同時に見せる:
 * - 新側 HTML を土台にレンダリング(=変更後の見た目)。その上に緑枠(追加=added∪modified の
 *   coalesce 済みブロック)を実要素へ OverlayHost で重ねる。
 * - 削除要素は新側レンダに存在しないので、「元あった位置」に赤い差し込みマーカー
 *   (planRemovedMarkers が決めた共通アンカー直後)を new doc へ注入して同一画面に示す。
 *   → スクロール1本で 追加(緑・実要素)も 削除(赤・差し込み)も追える。
 * - 削除ファイル(modifiedPresent=false)は新側レンダが空なので、例外的に旧側 HTML を土台にし、
 *   赤オーバーレイ(removed∪modified を実要素へ)を重ねる(この場合マーカー注入はしない)。
 * - 追加ファイル(originalPresent=false)は removedMarkers が空になるだけで、通常経路で動く。
 * 注入は allow-same-origin(allow-scripts 無し)な contentDocument への親側 DOM 操作。
 * REMOVED_MARK 付きの custom tag なので、緑オーバーレイが解決する実要素の index を壊さない。
 */
function InlineMerge({
  before,
  after,
  originalPresent,
  modifiedPresent,
  greenBlockPaths,
  redBlockPaths,
  removedMarkers,
}: {
  before: string;
  after: string;
  originalPresent: boolean;
  modifiedPresent: boolean;
  /** coalesceToBlocks(added∪modified)。新側 doc で解決して緑で描く。 */
  greenBlockPaths: NodePath[] | null;
  /** coalesceToBlocks(removed∪modified)。削除ファイル時に旧側 doc で赤描画するフォールバック用。 */
  redBlockPaths: NodePath[] | null;
  /** 新側 doc へ注入する削除マーカー計画(先行順)。 */
  removedMarkers: RemovedMarker[];
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  // 削除マーカー注入で DOM 高さが変わった後、緑オーバーレイに最終 DOM で測り直させるための版。
  const [layoutVersion, setLayoutVersion] = useState(0);
  // 新側レンダを土台にできるのは modifiedPresent のとき。削除ファイルは旧側を土台にする。
  const baseIsNew = modifiedPresent;
  const baseHtml = baseIsNew ? after : before;
  const canRender = baseIsNew ? modifiedPresent : originalPresent;

  // 新側土台のときだけ、赤い削除マーカーを new doc へ注入する(旧側土台の削除ファイルは
  // 全消しなので赤オーバーレイで足りる)。注入後に layoutVersion を上げ、緑オーバーレイを
  // 「マーカー注入後の最終 DOM」で測り直させる(注入前 DOM で測るとズレる/欠ける)。
  useEffect(() => {
    if (!loaded || !baseIsNew) return;
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    removeRemovedMarkers(doc);
    injectRemovedMarkers(doc, removedMarkers);
    setLayoutVersion((v) => v + 1);
    return () => removeRemovedMarkers(frameRef.current?.contentDocument);
  }, [loaded, baseIsNew, removedMarkers]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-center gap-3 border-b border-base-300 bg-base-100 p-1.5 text-[10px]">
        <span className="font-medium">{tr("htmlPreviewView.mergeView")}</span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-3 rounded-sm border border-green-500 bg-green-500/20" />
          {tr("status.added")}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-3 rounded-sm border border-dashed border-red-500 bg-red-500/20" />
          {tr("htmlPreviewView.deletedShownInOriginalPosition")}
        </span>
      </div>
      {/* relative: ◀▶ ジャンプコントロールの絶対配置の基準。overflow-hidden: iframe を収める。
          差分 box 自体は OverlayHost が iframe の contentDocument 内へ注入する(この層には出さない)。 */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {canRender ? (
          <>
            <Frame
              ref={frameRef}
              html={baseHtml}
              title={baseIsNew ? tr("htmlPreviewView.afterMerge") : tr("htmlPreviewView.beforeMerge")}
              sandbox="allow-same-origin"
              onLoad={() => setLoaded(true)}
            />
            <OverlayHost
              frameRef={frameRef}
              paths={baseIsNew ? greenBlockPaths : redBlockPaths}
              kind={baseIsNew ? "add" : "remove"}
              active={true}
              loaded={loaded}
              recomputeKey={layoutVersion}
            />
          </>
        ) : (
          <div className={NOTE}>{tr("browseMediaView.previewUnavailable")}</div>
        )}
      </div>
    </div>
  );
}

/** SideBySide のスペーサー(Ver2)注入マーカー属性/タグ。resolveNodePath はタグ名一致で
 * 兄弟インデックスを数えるため、既存タグ(div 等)と衝突しない専用タグ名を使う
 * (衝突すると挿入後に既存パスの兄弟インデックスがズレ、overlay/anchor 解決が壊れる)。 */
const SPACER_TAG = "astrolabe-diff-spacer";
const SPACER_MARK = "data-astrolabe-spacer";

/** doc から、以前このモジュールが挿入したスペーサー要素を全て取り除く(冪等)。
 * スペーサー OFF への切替時の原状回復、および再計算前のクリーンアップに使う。 */
function removeSpacers(doc: Document | null | undefined) {
  doc?.querySelectorAll(`[${SPACER_MARK}]`).forEach((el) => el.remove());
}

/** 「詰め物」であることが一目で分かる見た目(薄いグレー地+破線+ラベル)のダミー要素を
 * afterEl の直後(afterend)に挿入する。iframe 内ドキュメント自身の CSS(daisyUI 等)は
 * 期待できないため、色はインラインスタイルで明示指定する(テーマに依存させない)。 */
function insertSpacer(doc: Document, afterEl: Element, heightPx: number) {
  const spacer = doc.createElement(SPACER_TAG);
  spacer.setAttribute(SPACER_MARK, "1");
  spacer.setAttribute(
    "style",
    [
      "display:flex",
      "align-items:center",
      "justify-content:center",
      `height:${Math.max(heightPx, 1)}px`,
      "width:100%",
      "box-sizing:border-box",
      "overflow:hidden",
      "background:#e5e7eb",
      "border-top:1px dashed #9ca3af",
      "border-bottom:1px dashed #9ca3af",
      "color:#6b7280",
      "font:11px/1.4 -apple-system,sans-serif",
      "user-select:none",
    ].join(";"),
  );
  spacer.textContent = tr("htmlPreviewView.diffSpacing");
  afterEl.insertAdjacentElement("afterend", spacer);
}

/** Inline マージ表示の「削除マーカー」用の専用タグ/印(スペーサーと同様、resolveNodePath の
 * tag/index を壊さない custom tag を使い、印属性で確実にクリーンアップする)。 */
const REMOVED_TAG = "astrolabe-diff-removed";
const REMOVED_MARK = "data-astrolabe-removed";

/** doc から、以前このモジュールが挿入した削除マーカーを全て取り除く(冪等)。 */
function removeRemovedMarkers(doc: Document | null | undefined) {
  doc?.querySelectorAll(`[${REMOVED_MARK}]`).forEach((el) => el.remove());
}

/** 削除マーカー1個(薄赤地+赤破線+「削除: <tag>」ラベル)を生成する。テーマに依存させない
 * ため色はインラインで明示(iframe 内には daisyUI 等の CSS が無い)。 */
function makeRemovedMarker(doc: Document, tag: string): Element {
  const marker = doc.createElement(REMOVED_TAG);
  marker.setAttribute(REMOVED_MARK, "1");
  marker.setAttribute(
    "style",
    [
      "display:flex",
      "align-items:center",
      "gap:6px",
      "min-height:22px",
      "padding:2px 8px",
      "width:100%",
      "box-sizing:border-box",
      "overflow:hidden",
      "background:#fee2e2",
      "border:1px dashed #ef4444",
      "color:#b91c1c",
      "font:11px/1.4 -apple-system,sans-serif",
      "user-select:none",
    ].join(";"),
  );
  marker.textContent = tr("htmlPreviewView.deleted", tag);
  return marker;
}

/**
 * planRemovedMarkers() の計画に従い、新側 doc へ削除マーカーを注入する。
 * 同じ (anchor, position) に複数入るときは、直前に入れたマーカーの afterend へ連結して
 * 元の並び順を保つ(計画は先行順で渡ってくる前提)。挿入は custom tag なので、緑オーバーレイ
 * が解決する実要素(div/p 等)の兄弟インデックスはズレない。 */
function injectRemovedMarkers(doc: Document, markers: RemovedMarker[]) {
  const lastByKey = new Map<string, Element>();
  for (const m of markers) {
    const ref = m.anchorPath ? resolveNodePath(doc, m.anchorPath) : doc.body;
    if (!ref) continue;
    const marker = makeRemovedMarker(doc, m.tag);
    const key = `${m.anchorPath ?? "#body"}|${m.position}`;
    const prev = lastByKey.get(key);
    if (prev) {
      prev.insertAdjacentElement("afterend", marker);
    } else if (m.position === "afterbegin") {
      ref.insertAdjacentElement("afterbegin", marker);
    } else {
      ref.insertAdjacentElement("afterend", marker);
    }
    lastByKey.set(key, marker);
  }
}

/** doc 内で、paths それぞれの要素の「絶対」上端位置(px)を測る。
 * 「絶対」= getBoundingClientRect().top + 現在の scrollTop(=スクロール位置に依存しない、
 * ドキュメント先頭からの距離)。解決できなかったパスは結果に含めない。 */
function measureAnchorTops(doc: Document, paths: NodePath[]): Map<NodePath, number> {
  const map = new Map<NodePath, number>();
  const scroller = doc.scrollingElement;
  if (!scroller) return map;
  for (const path of paths) {
    const el = resolveNodePath(doc, path);
    if (!el) continue;
    map.set(path, el.getBoundingClientRect().top + scroller.scrollTop);
  }
  return map;
}

interface MeasuredAnchor {
  path: NodePath;
  leftTop: number;
  rightTop: number;
}

/**
 * SideBySide 2つの iframe 間の「高さ揃え」+ スクロール同期をまとめて担うフック。
 * 挙動は直交3設定(ScrollSettings)を resolveSyncPlan() で {injectSpacers, attachListeners,
 * useAnchor} に落として決める:
 * - injectSpacers(=spacer): 高さ差ぶんのスペーサーを短い側へ注入して物理的に揃える。
 *   連動とは独立(スペーサーだけ ON も可)。
 * - attachListeners(=scrollLink): スクロール同期リスナーを張る。
 * - useAnchor(=scrollLink && anchorSync): 縦同期をアンカー基準(anchorScrollTop)で行う。
 *   false のときは割合同期にフォールバック。
 *
 * 【設計 / 旧バグ対策】注入・再測定・リスナー(再)アタッチを全部この1つの useEffect に集約し、
 * bothLoaded / 各設定 / anchorPaths のどれかが変わるたびに「前回のリスナー&スペーサー除去 →
 * 注入 → 実測 → 新しいリスナーアタッチ」を必ずこの順序で回す(以前 onLoad で一度だけ張って
 * いたため、片側先読み込みで早期 return したり、設定変更で再アタッチされず「連動が効かない」
 * 症状があった。集約により両方向とも確実に張られ、設定変更にも追従する)。注入は allow-scripts
 * 無しの allow-same-origin な contentDocument への親側 DOM 操作(ページ自身の JS は動かない)。
 */
function useSideBySideAlignment(
  leftFrameRef: RefObject<HTMLIFrameElement | null>,
  rightFrameRef: RefObject<HTMLIFrameElement | null>,
  anchorPaths: NodePath[],
  settings: ScrollSettings,
  bothLoaded: boolean,
  /** spacer 注入(または「注入なし」の確定)後に呼ぶ。オーバーレイに「最終 DOM で測り直せ」と
   * 伝えるためのシグナル(HtmlSideBySide が layoutVersion を上げ、recomputeKey として渡す)。 */
  onAfterLayout: () => void,
) {
  const syncingRef = useRef(false);
  const { scrollLink, anchorSync, spacer } = settings;

  useEffect(() => {
    const plan = resolveSyncPlan({ scrollLink, anchorSync, spacer });
    const leftFrame = leftFrameRef.current;
    const rightFrame = rightFrameRef.current;
    const leftDoc = leftFrame?.contentDocument;
    const rightDoc = rightFrame?.contentDocument;
    const leftWin = leftFrame?.contentWindow;
    const rightWin = rightFrame?.contentWindow;
    if (!bothLoaded || !leftFrame || !rightFrame || !leftDoc || !rightDoc || !leftWin || !rightWin) {
      return;
    }

    // 前回分のスペーサーを一旦除去し、クリーンなレイアウトから測り直す(冪等)。
    removeSpacers(leftDoc);
    removeSpacers(rightDoc);

    if (plan.injectSpacers && anchorPaths.length >= 2) {
      const leftTops = measureAnchorTops(leftDoc, anchorPaths);
      const rightTops = measureAnchorTops(rightDoc, anchorPaths);
      const pairs = anchorPaths
        .map((path) => ({ path, oldTop: leftTops.get(path), newTop: rightTops.get(path) }))
        .filter(
          (p): p is { path: NodePath; oldTop: number; newTop: number } =>
            p.oldTop !== undefined && p.newTop !== undefined,
        )
        .sort((a, b) => a.oldTop - b.oldTop);

      for (const placement of computeSpacerPlacements(pairs)) {
        const anchor = pairs[placement.afterAnchorIndex];
        const doc = placement.side === "old" ? leftDoc : rightDoc;
        const el = resolveNodePath(doc, anchor.path);
        if (el) insertSpacer(doc, el, placement.height);
      }
    }

    // 注入(または注入なしの確定)が済んだので、オーバーレイに最終 DOM で測り直させる。
    // これにより「子(OverlayHost)の effect が親(この effect)より先に走ってスペーサー注入前の
    // DOM を測ってしまい、3個目以降の枠がズレる/欠ける」問題を解消する。
    onAfterLayout();

    // 連動 OFF: スペーサー除去だけ後始末して、リスナーは張らない(=独立スクロール)。
    if (!plan.attachListeners) {
      return () => {
        removeSpacers(leftFrameRef.current?.contentDocument);
        removeSpacers(rightFrameRef.current?.contentDocument);
      };
    }

    // スクロール同期用のアンカー実測は、spacer 注入後(あれば)の最終レイアウトで行う。
    const leftTopsFinal = measureAnchorTops(leftDoc, anchorPaths);
    const rightTopsFinal = measureAnchorTops(rightDoc, anchorPaths);
    const anchors: MeasuredAnchor[] = anchorPaths
      .map((path) => ({ path, leftTop: leftTopsFinal.get(path), rightTop: rightTopsFinal.get(path) }))
      .filter((p): p is MeasuredAnchor => p.leftTop !== undefined && p.rightTop !== undefined);

    const mirror = (
      from: HTMLIFrameElement,
      to: HTMLIFrameElement,
      direction: "leftToRight" | "rightToLeft",
    ) => {
      if (syncingRef.current) return;
      const fromEl = from.contentDocument?.scrollingElement;
      const toEl = to.contentDocument?.scrollingElement;
      if (!fromEl || !toEl) return;
      syncingRef.current = true;

      // 横方向は常に比率同期(左右で横幅が揃っていることが多く、アンカーの恩恵が小さい)。
      const fromXMax = fromEl.scrollWidth - fromEl.clientWidth;
      const xFrac = fromXMax > 0 ? fromEl.scrollLeft / fromXMax : 0;
      const toXMax = toEl.scrollWidth - toEl.clientWidth;
      toEl.scrollLeft = toXMax > 0 ? xFrac * toXMax : 0;

      // 縦方向: useAnchor かつアンカーがあればアンカー基準、それ以外は割合同期。
      const anchorOffsets: AnchorOffset[] = plan.useAnchor
        ? anchors.map((a) =>
            direction === "leftToRight"
              ? { from: a.leftTop, to: a.rightTop }
              : { from: a.rightTop, to: a.leftTop },
          )
        : [];
      const anchored = plan.useAnchor ? anchorScrollTop(anchorOffsets, fromEl.scrollTop) : null;
      if (anchored !== null) {
        const toYMax = Math.max(toEl.scrollHeight - toEl.clientHeight, 0);
        toEl.scrollTop = Math.max(0, Math.min(toYMax, anchored));
      } else {
        const fromYMax = fromEl.scrollHeight - fromEl.clientHeight;
        const yFrac = fromYMax > 0 ? fromEl.scrollTop / fromYMax : 0;
        const toYMax = toEl.scrollHeight - toEl.clientHeight;
        toEl.scrollTop = toYMax > 0 ? yFrac * toYMax : 0;
      }

      // 相手側で発火する scroll イベント(あれば)が処理された後に解除する。
      requestAnimationFrame(() => {
        syncingRef.current = false;
      });
    };

    const onLeftScroll = () => mirror(leftFrame, rightFrame, "leftToRight");
    const onRightScroll = () => mirror(rightFrame, leftFrame, "rightToLeft");
    leftWin.addEventListener("scroll", onLeftScroll);
    rightWin.addEventListener("scroll", onRightScroll);

    return () => {
      leftWin.removeEventListener("scroll", onLeftScroll);
      rightWin.removeEventListener("scroll", onRightScroll);
      removeSpacers(leftFrameRef.current?.contentDocument);
      removeSpacers(rightFrameRef.current?.contentDocument);
    };
  }, [leftFrameRef, rightFrameRef, anchorPaths, scrollLink, anchorSync, spacer, bothLoaded, onAfterLayout]);
}

/** 変更前/変更後を左右に並べて表示(ワイプの代わり)。各カラムの外側に、その側の
 * 差分ガターを添える(左=旧側バー、右=新側バー、あくまで近似の目安 = GUTTER_HINT)。
 * 両方の iframe を同じ flex row の flex-1 セルに収めて高さを揃え、両方が実ファイルの
 * ときはスクロールを同期する(既定: アンカー同期。詳細は useSideBySideAlignment 参照)。
 * before/after が null の側(追加/削除ファイルで存在しない側)は iframe を出さず
 * 「なし」のプレースホルダにする(DiffSurfaceView の null-ref→空という約束をそのまま
 * UI に反映)。
 *
 * 両ペインとも常に sandbox="allow-same-origin"(allow-scripts 無し)を付与する
 * (Frame コメント参照)。以前は左(変更前)側だけ canSync(=両側揃っているか)に
 * 連動させていたため、canSync が false になるケースで左側が same-origin を失って
 * いた。スクロール同期の可否(canSync)と「same-origin を与えるか」は本来別の関心事
 * なので分離し、sandbox は両ペインとも無条件に allow-same-origin にする(scroll-mirror
 * の wiring だけ canSync で制御する)。差分オーバーレイも同じ理由で両ペインに描く:
 * 旧ペイン=赤(削除 = removed∪modified を旧ドキュメントで解決)、
 * 新ペイン=緑(追加 = added∪modified を新ドキュメントで解決)。 */
function HtmlSideBySide({
  before,
  after,
  oldBars,
  newBars,
  overlayActive,
  oldOverlayPaths,
  newOverlayPaths,
  anchorPaths,
  scrollSettings,
}: {
  before: string | null;
  after: string | null;
  oldBars: GutterBar[];
  newBars: GutterBar[];
  overlayActive: boolean;
  /** removed∪modified。旧(左)ペインの contentDocument で解決して赤で描く。 */
  oldOverlayPaths: NodePath[] | null;
  /** added∪modified。新(右)ペインの contentDocument で解決して緑で描く。 */
  newOverlayPaths: NodePath[] | null;
  /** 両ドキュメントで一致・不変な要素のパス(高さ揃え/スクロール同期のアンカー候補)。 */
  anchorPaths: NodePath[];
  /** 連動/要素で同期/スペーサー の独立3設定。 */
  scrollSettings: ScrollSettings;
}) {
  const leftFrameRef = useRef<HTMLIFrameElement | null>(null);
  const rightFrameRef = useRef<HTMLIFrameElement | null>(null);
  const canSync = before !== null && after !== null;
  const [leftLoaded, setLeftLoaded] = useState(false);
  const [rightLoaded, setRightLoaded] = useState(false);
  const bothLoaded = canSync && leftLoaded && rightLoaded;

  // spacer 注入などで DOM レイアウトが変わった後、オーバーレイに「最終 DOM で測り直せ」と
  // 伝えるためのバージョン。useSideBySideAlignment が注入完了時に上げ、recomputeKey として
  // 両 OverlayHost に渡す(子 effect が親 effect より先に走って注入前 DOM を測る問題を解消)。
  const [layoutVersion, setLayoutVersion] = useState(0);
  const bumpLayout = useCallback(() => setLayoutVersion((v) => v + 1), []);

  // 高さ揃え + スクロール同期は、注入・再測定・リスナー(再)アタッチを1つの effect に
  // 集約して担う(戻り値なし。onLoad は下の handle* で loaded state を立てるだけ)。
  useSideBySideAlignment(leftFrameRef, rightFrameRef, anchorPaths, scrollSettings, bothLoaded, bumpLayout);

  const handleLeftLoad = useCallback(() => setLeftLoaded(true), []);
  const handleRightLoad = useCallback(() => setRightLoaded(true), []);

  const cell = (
    html: string | null,
    label: string,
    labelClass: string,
    bars: GutterBar[],
    frameRef: RefObject<HTMLIFrameElement | null>,
    onLoad: () => void,
    overlay: ReactNode,
  ) => (
    <div className="flex min-h-0 min-w-0 flex-1 flex-row">
      <DiffGutter bars={bars} />
      {/* relative: ◀▶ ジャンプコントロール(overlay)の絶対配置の基準。overflow-hidden: iframe を収める。
          差分 box 自体は OverlayHost が iframe の contentDocument 内へ注入する。 */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <Label text={label} className={`left-1 top-1 font-semibold ${labelClass}`} />
        {html !== null ? (
          <>
            <Frame ref={frameRef} html={html} title={label} sandbox="allow-same-origin" onLoad={onLoad} />
            {overlay}
          </>
        ) : (
          <div className={NOTE}>（{label}{tr("htmlPreviewView.none")}</div>
        )}
      </div>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-row divide-x divide-base-300">
      {cell(
        before,
        tr("htmlPreviewView.before"),
        "text-red-500",
        oldBars,
        leftFrameRef,
        handleLeftLoad,
        <OverlayHost
          frameRef={leftFrameRef}
          paths={oldOverlayPaths}
          kind="remove"
          active={overlayActive}
          loaded={leftLoaded}
          recomputeKey={layoutVersion}
        />,
      )}
      {cell(
        after,
        tr("htmlPreviewView.after"),
        "text-green-500",
        newBars,
        rightFrameRef,
        handleRightLoad,
        <OverlayHost
          frameRef={rightFrameRef}
          paths={newOverlayPaths}
          kind="add"
          active={overlayActive}
          loaded={rightLoaded}
          recomputeKey={layoutVersion}
        />,
      )}
    </div>
  );
}

/**
 * .html/.htm の差分ビュー。[Text | プレビュー] トグルで切り替える(MarkdownDiffView と
 * 同じ形。既定: プレビュー)。
 * - Text: 従来の「差分」タブ。TextDiffSurfaceView(Monaco) の生 HTML テキスト diff(逃げ道
 *   =正確なソース差分はこちら。レンダリング後の HTML は旧/新で高さが揃わないため、
 *   ピクセル単位で正確な diff は原理的に作れない。プレビューは「見た目をざっと見比べる」
 *   ためのものと割り切る)。
 * - プレビュー(既定): アプリ共通の diffViewMode(ストア、Monaco/MarkdownDiffView と共通、
 *   上部の DiffToolbar の Inline/Side-by-side トグルで切り替える)に応じて Blink /
 *   SideBySide を切り替える。以前このビュー専用に置いていた下段の [Inline|SideBySide]
 *   トグルは、上部のトグルと同じ diffViewMode を操作するだけの重複コントロールだった
 *   ため廃止した(操作先は同じストア値、UI が2箇所にあると混乱するだけで意味がない)。
 *   - diffViewMode === "inline" → Blink: 旧/新を同じ位置に表示し ‹変更前/変更後› で
 *     瞬時に切り替える。高さがどれだけ違っても破綻しない、数少ない「正確な」比較手段。
 *   - diffViewMode === "sideBySide" → 旧/新を左右の iframe に並べる。
 * 追加/削除ファイル(片側 ref===null)は useFileContentOrEmpty が synthetic な空文字列を
 * 返す。Blink/SideBySide とも、存在しない側はその空文字列を iframe に流し込まず
 * 「なし」のプレースホルダとして明示する(空白ページと「存在しない」の混同を避ける)。
 * Text は Monaco 側で従来通り全行 追加/削除 として表示される。
 * Inline/SideBySide にはそれぞれ、iframe の外側の細い列に赤/緑/amber の差分ガターを
 * 添える(htmlDiffGutter.ts が HTML ソースを行単位でざっくり diff した近似表示。
 * サンドボックスされた iframe の中身には一切注入しない)。レンダリング後の位置とは
 * 対応しない近似であることを明示するため、控えめな見た目 + ツールチップ(GUTTER_HINT)
 * に留める(demote)。このガター自体は本 fix の対象外(amber を含め既存のまま)。
 *
 * 差分オーバーレイ(実験的、既定 OFF): プレビュー内のもう1つのトグル [通常|差分オーバーレイ]
 * (local state。アプリ全体の diffViewMode とは独立)。ON にすると、上のガター(近似)とは
 * 別に、htmlTreeDiff.ts で旧/新の DOM 構造を要素単位で diff し、実際にレンダリングされた
 * iframe の中から該当ノードを再特定して、その要素の box を iframe の contentDocument 内へ
 * 「ドキュメント座標」で注入する(useInjectedOverlay 参照。box は中身と一緒にスクロールする
 * ので、ビューポート外間引きもスクロール再計算も不要)。旧方式は parent 側に viewport 相対の
 * box を置いて画面外を間引いていたため、初期表示の折り返しより下の変更に box が付かず空に
 * なる不具合があった(実データ licenses.html で顕在化)。これを iframe 内注入で根治した。
 *
 * 色は Text 差分と厳密に対応させる(amber は使わない、OverlayKind 参照):
 * - 新側(変更後)ペイン = 緑のみ。newOverlaySet = added∪modified を新ドキュメントで解決。
 * - 旧側(変更前)ペイン = 赤のみ。oldOverlaySet = removed∪modified を旧ドキュメントで解決。
 * つまり modified なノードは「旧要素の削除(赤・旧側)」+「新要素の追加(緑・新側)」の
 * 2つに分解して両ペインへ振り分ける。旧側にも重ね描きするようになったため、以前
 * (v1)にあった「削除ノードは件数バッジのみで重ね描きしない」という制限は撤廃した。
 * Blink(Inline)ではさらに coalesceToBlocks() で「最小の囲みブロック」単位に丸めてから
 * 描く(1画面しか見えない都合上、ノード単位だと数が多すぎるため。SideBySide はノード
 * 単位のまま)。ノードの対応付け自体は兄弟インデックスに基づくヒューリスティックなので、
 * 兄弟の並び替えは削除+追加として現れる等の限界がある(htmlTreeDiff.ts 冒頭のコメント参照)。
 *
 * SideBySide のスクロール設定(直交3チェック、localStorage 永続。既定: 連動 ON / 要素で
 * 同期 ON / スペーサー OFF): 旧/新でレンダリング後の高さが違うと素朴な「割合コピー」では
 * ズレる。findMatchedAnchorPaths() で両側に共通・不変な要素を求め、selectAnchorPaths() で
 * 間引いたものを「アンカー」として useSideBySideAlignment(HtmlSideBySide 内)に渡す。
 * - 連動: 左右スクロールを追従(OFF=独立スクロール)。
 * - 要素で同期(連動時のみ有効): アンカー基準で「同じ内容を同じ高さに」揃える(OFF=割合同期)。
 * - スペーサー: アンカー区間の高さ差ぶんの詰め物を短い側へ注入し、高さそのものを揃える。
 *   連動とは独立に効く(スペーサーだけ ON も可)。
 * 挙動の組み合わせは resolveSyncPlan() が純関数として決める(scrollAnchor.ts)。
 *
 * TextSurface は呼び出し側が差し替え可能(既定 TextDiffSurfaceView)。BranchDiffSurface は
 * HunkStagingPanel を含まない MonacoBranchDiffSurface を渡す（DiffTextSurfaceComponent 参照）。
 */
export function HtmlPreviewView({
  target,
  TextSurface = TextDiffSurfaceView,
}: {
  target: DiffTarget;
  TextSurface?: DiffTextSurfaceComponent;
}) {
  const repoPath = useAppStore((s) => s.repoPath);
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  // 既定は Text(正確なソース差分)。プレビューは明示的に選んだときだけ。
  const [mode, setMode] = useState<Mode>("text");
  // プレビューを開いたら最初から差分オーバーレイが乗っている状態を既定にする(実験的)。
  const [overlayMode, setOverlayMode] = useState<OverlayMode>("overlay");
  const overlayActive = overlayMode === "overlay";
  // スクロール設定(独立3チェック、localStorage 永続。既定: 連動 ON / 要素で同期 ON /
  // スペーサー OFF)。lazy 初期化で localStorage から読み、変更時に書き戻す。
  const [scrollLink, setScrollLinkState] = useState(getScrollLink);
  const [anchorSync, setAnchorSyncState] = useState(getAnchorSync);
  const [spacer, setSpacerState] = useState(getSpacer);
  const scrollSettings = useMemo<ScrollSettings>(
    () => ({ scrollLink, anchorSync, spacer }),
    [scrollLink, anchorSync, spacer],
  );
  const toggleScrollLink = (v: boolean) => setScrollLinkState(setScrollLink(v));
  const toggleAnchorSync = (v: boolean) => setAnchorSyncState(setAnchorSync(v));
  const toggleSpacer = (v: boolean) => setSpacerState(setSpacer(v));

  const original = useFileContentOrEmpty(repoPath, target.originalPath, target.originalRef);
  const modified = useFileContentOrEmpty(repoPath, target.modifiedPath, target.modifiedRef);

  const originalPresent = target.originalRef !== null;
  const modifiedPresent = target.modifiedRef !== null;

  const gutters = useMemo(() => {
    if (!original.data || !modified.data) return null;
    return computeHtmlDiffGutters(original.data.text, modified.data.text);
  }, [original.data, modified.data]);

  // 実験的トグルが ON のときだけ計算する(OFF のときは無駄な DOMParser 呼び出しを避ける)。
  const treeDiff = useMemo(() => {
    if (!overlayActive || !original.data || !modified.data) return null;
    return diffHtmlTrees(original.data.text, modified.data.text);
  }, [overlayActive, original.data, modified.data]);

  // modified を2種に分ける:
  // - prunedModified: 「葉」の modified(自ノードの変更で、変更された子孫を持たない)= 要素の箱。
  // - textTargets: 「他の変更の真祖先になっているコンテナ」= 要素全体ではなく直下テキストの箱。
  //   (直下テキストが変わっただけの <body>/<div> 等。要素で囲むと全面矩形/root 除外になり、
  //    かつ coalesce の dedupeToMaximal が変更された子孫を吸収してしまう。text:: ターゲットに
  //    振り替えることで「要素の箱」と「直下テキストの箱」を同じ overlay 経路で統一する。
  //    実データ licenses.html: ライセンス文が body 直下テキストにもあり、その変更にスペーサーは
  //    入るのに overlay 箱が付かなかった不一致の本修正。containerModifiedPaths / textTargetPath 参照)。
  const prunedModified = useMemo(
    () => (treeDiff ? pruneContainerModified(treeDiff) : []),
    [treeDiff],
  );
  const textTargets = useMemo(
    () => (treeDiff ? containerModifiedPaths(treeDiff).map(textTargetPath) : []),
    [treeDiff],
  );

  // 旧(赤)/新(緑)それぞれの重ね描き対象パス。要素 modified(コンテナ除去済み)+ 直下テキスト
  // ターゲットは両側に含める(旧要素の削除+新要素の追加として分解し、直下テキストは両側で
  // 各自の内容を囲む)。SideBySide はこれをそのままノード単位で描く(coalesce しない)。
  const oldOverlayPaths = useMemo(() => {
    if (!treeDiff) return null;
    return [...treeDiff.removed, ...prunedModified, ...textTargets];
  }, [treeDiff, prunedModified, textTargets]);
  const newOverlayPaths = useMemo(() => {
    if (!treeDiff) return null;
    return [...treeDiff.added, ...prunedModified, ...textTargets];
  }, [treeDiff, prunedModified, textTargets]);

  // Inline(Blink / マージ表示)専用: 要素ターゲットだけ最小の囲みブロックへ丸める(ノード単位
  // だと数が多すぎるため)。テキストターゲットは丸め対象外なので coalesce 後に連結する。
  const oldBlockPaths = useMemo(() => {
    if (diffViewMode !== "inline" || !treeDiff) return null;
    return [...coalesceToBlocks([...treeDiff.removed, ...prunedModified]), ...textTargets];
  }, [diffViewMode, treeDiff, prunedModified, textTargets]);
  const newBlockPaths = useMemo(() => {
    if (diffViewMode !== "inline" || !treeDiff) return null;
    return [...coalesceToBlocks([...treeDiff.added, ...prunedModified]), ...textTargets];
  }, [diffViewMode, treeDiff, prunedModified, textTargets]);

  // Inline マージ表示(オーバーレイ ON の Inline)専用: 削除ブロックを新側レンダの「元あった
  // 位置」へ赤マーカーとして差し込む計画。削除ブロック = coalesceToBlocks(removed)、共通
  // アンカー = findMatchedAnchorPaths(旧/新で不変な要素)。inline かつ overlay のときだけ計算。
  const removedMarkers = useMemo(() => {
    if (diffViewMode !== "inline" || !overlayActive || !treeDiff || !original.data || !modified.data) {
      return [];
    }
    const removedBlocks = coalesceToBlocks(treeDiff.removed);
    if (removedBlocks.length === 0) return [];
    const matched = findMatchedAnchorPaths(original.data.text, modified.data.text);
    return planRemovedMarkers(original.data.text, removedBlocks, matched);
  }, [diffViewMode, overlayActive, treeDiff, original.data, modified.data]);

  // SideBySide 専用: 高さ揃え/スクロール同期のアンカー候補。sideBySide 表示のときだけ
  // 計算する(inline では使わない)。html:0 / html:0/body:0 自体は情報量が薄いので
  // 除外し(セグメント数 < 3)、多すぎる場合は selectAnchorPaths で間引く。
  const anchorPaths = useMemo(() => {
    if (diffViewMode !== "sideBySide" || !original.data || !modified.data) return [];
    const matched = findMatchedAnchorPaths(original.data.text, modified.data.text);
    const candidates = matched.filter((p) => p.split("/").length >= 3);
    return selectAnchorPaths(candidates, 40);
  }, [diffViewMode, original.data, modified.data]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {(original.isError || modified.isError) && (
        <p className="px-2 py-1 text-xs text-error">{tr("fileHistoryModal.failedToRetrieveDiff")}</p>
      )}

      <div className="flex items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
        <div className="join">
          <button
            type="button"
            aria-pressed={mode === "text"}
            className={`join-item btn btn-xs ${mode === "text" ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setMode("text")}
          >
            Text
          </button>
          <button
            type="button"
            aria-pressed={mode === "preview"}
            className={`join-item btn btn-xs ${mode === "preview" ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setMode("preview")}
          >
            {tr("browseTextViewer.preview")}
          </button>
        </div>

        {mode === "preview" && (
          <div className="flex items-center gap-1.5">
            <div className="join">
              <button
                type="button"
                aria-pressed={overlayMode === "normal"}
                className={`join-item btn btn-xs ${overlayMode === "normal" ? "btn-primary" : "btn-ghost border border-base-300"}`}
                onClick={() => setOverlayMode("normal")}
              >
                {tr("htmlPreviewView.normal")}
              </button>
              <button
                type="button"
                aria-pressed={overlayMode === "overlay"}
                className={`join-item btn btn-xs ${overlayMode === "overlay" ? "btn-primary" : "btn-ghost border border-base-300"}`}
                onClick={() => setOverlayMode("overlay")}
                title={tr("htmlPreviewView.drawBoxesForChangesDirectlyOver")}
              >
                {tr("htmlPreviewView.diffOverlay")}
              </button>
            </div>
            <span className="badge badge-warning badge-outline badge-xs">{tr("htmlPreviewView.experimental")}</span>
            {overlayActive && treeDiff && (
              <div className="flex items-center gap-1 text-[10px] opacity-80">
                <span
                  className="badge badge-ghost badge-xs text-green-600 dark:text-green-400"
                  title={tr("htmlPreviewView.overlaidInGreenOnTheAfter")}
                >
                  {tr("status.added")} {treeDiff.added.length}
                </span>
                <span className="badge badge-ghost badge-xs" title={tr("htmlPreviewView.theBeforeRedAndAfterGreen")}>
                  {tr("status.modified")} {treeDiff.modified.length}
                </span>
                <span
                  className="badge badge-ghost badge-xs text-red-600 dark:text-red-400"
                  title={tr("htmlPreviewView.shownInRedOverTheBefore")}
                >
                  {tr("status.deleted")} {treeDiff.removed.length}
                </span>
              </div>
            )}
          </div>
        )}

        {mode === "preview" && diffViewMode === "sideBySide" && (
          // 直交3設定の独立チェックを折りたたみ(daisyUI dropdown)に収める。排他トグルではない。
          <div className="dropdown dropdown-end">
            <button type="button" tabIndex={0} className="btn btn-ghost btn-xs gap-1">
              {tr("htmlPreviewView.scrollSettings")}
            </button>
            <div
              tabIndex={0}
              className="dropdown-content z-30 mt-1 flex w-56 flex-col gap-1.5 rounded border border-base-300 bg-base-100 p-2 text-[11px] shadow"
            >
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={scrollLink}
                  onChange={(e) => toggleScrollLink(e.target.checked)}
                />
                <span>{tr("htmlPreviewView.linked")}<span className="opacity-60">{tr("htmlPreviewView.syncScrolling")}</span></span>
              </label>
              <label
                className={`flex items-center gap-2 ${scrollLink ? "cursor-pointer" : "cursor-not-allowed opacity-40"}`}
                title={scrollLink ? "" : tr("htmlPreviewView.enabledOnlyWhenLinkedIsOn")}
              >
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={anchorSync}
                  disabled={!scrollLink}
                  onChange={(e) => toggleAnchorSync(e.target.checked)}
                />
                <span>{tr("htmlPreviewView.syncByElement")}<span className="opacity-60">{tr("htmlPreviewView.alignMatchingContent")}</span></span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={spacer}
                  onChange={(e) => toggleSpacer(e.target.checked)}
                />
                <span>{tr("htmlPreviewView.spacer")}<span className="opacity-60">{tr("htmlPreviewView.fillHeightDifferencesWithWhitespace")}</span></span>
              </label>
            </div>
          </div>
        )}
      </div>

      {mode === "text" ? (
        <TextSurface target={target} />
      ) : !original.data || !modified.data || !gutters ? (
        <div className={NOTE}>{tr("app.loading")}</div>
      ) : (
        // プレビュー本体は「Inline マージ」「Inline ブリンク」「SideBySide」のうち必ず1つだけを
        // マウントする(相互排他)。key を表示モードごとに変えることで、モード切替時に前の
        // サブツリー(iframe/オーバーレイ層)を確実に unmount → 新規 mount させ、SBS の
        // オーバーレイが Inline 表示中に DOM に残る/別ペインに紛れ込むといった取り違えを防ぐ
        // (React はコンポーネント型が違えば元々 remount するが、key で不変条件として明示する)。
        <div
          key={
            diffViewMode === "inline" ? (overlayActive ? "inline-overlay" : "inline-blink") : "sbs"
          }
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          {diffViewMode === "inline" ? (
            // オーバーレイ ON の Inline = マージ表示(削除赤+追加緑を1画面)。前/後の切替は無し。
            // オーバーレイ OFF の Inline = 従来のブリンク(変更前/変更後 切替ボタンを残す)。
            overlayActive ? (
              <InlineMerge
                before={original.data.text}
                after={modified.data.text}
                originalPresent={originalPresent}
                modifiedPresent={modifiedPresent}
                greenBlockPaths={newBlockPaths}
                redBlockPaths={oldBlockPaths}
                removedMarkers={removedMarkers}
              />
            ) : (
              <Blink
                before={original.data.text}
                after={modified.data.text}
                originalPresent={originalPresent}
                modifiedPresent={modifiedPresent}
                oldBars={gutters.oldBars}
                newBars={gutters.newBars}
                overlayActive={overlayActive}
                oldBlockPaths={oldBlockPaths}
                newBlockPaths={newBlockPaths}
              />
            )
          ) : (
            <HtmlSideBySide
              before={originalPresent ? original.data.text : null}
              after={modifiedPresent ? modified.data.text : null}
              oldBars={gutters.oldBars}
              newBars={gutters.newBars}
              overlayActive={overlayActive}
              oldOverlayPaths={oldOverlayPaths}
              newOverlayPaths={newOverlayPaths}
              anchorPaths={anchorPaths}
              scrollSettings={scrollSettings}
            />
          )}
        </div>
      )}
    </div>
  );
}

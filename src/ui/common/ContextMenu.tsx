import { tr } from "../../lib/i18n";
import { useCallback, useEffect, useState, type ReactNode } from "react";

export interface ContextMenuItem {
  label: string;
  /** ラベル下に薄く出す補足説明（「何が起きるか」の 1 文）。省略可。 */
  description?: string;
  /** children と併用すると、ラベルとサブメニューの矢印を別操作にする。 */
  onClick?: () => void;
  /** 破壊的操作（赤字表示）。 */
  danger?: boolean;
  disabled?: boolean;
  /** true にすると項目の代わりに区切り線を描く（label は無視）。 */
  separator?: boolean;
  /** 指定するとこの項目はサブメニュートリガーになる（hover/矢印クリックでフライアウト表示する）。 */
  children?: ContextMenuItem[];
}

interface MenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

/** メニュー項目 1 段分（トップレベル/サブメニュー共通で再帰的に使う）。 */
function MenuItems({
  items,
  flipLeft,
  onClose,
}: {
  items: ContextMenuItem[];
  flipLeft: boolean;
  onClose: () => void;
}) {
  // 現在開いているサブメニューの label。同じ階層で 1 つだけ開ける。
  const [openLabel, setOpenLabel] = useState<string | null>(null);

  return (
    <>
      {items.map((item, i) => {
        if (item.separator) return <li key={`sep-${i}`} className="my-0.5 border-t border-base-300" />;
        const hasChildren = !!item.children && item.children.length > 0;
        const open = hasChildren && openLabel === item.label;
        return (
          <li
            key={item.label}
            className="relative"
            onMouseEnter={() => setOpenLabel(hasChildren ? item.label : null)}
          >
            <div className="min-w-0 flex-nowrap items-stretch gap-0 p-0" style={{ display: "flex" }}>
              <button
                type="button"
                className={`flex min-w-0 flex-1 justify-between px-2 py-1 text-left ${item.danger ? "text-error" : ""} ${
                  item.disabled ? "pointer-events-none opacity-40" : ""
                }`}
                onClick={(e) => {
                  if (item.disabled) return;
                  if (hasChildren && !item.onClick) {
                    // サブメニュートリガー: メニュー自体は閉じず開閉だけトグルする
                    // （hover が効かないタッチ操作等のフォールバック）。
                    e.stopPropagation();
                    setOpenLabel((prev) => (prev === item.label ? null : item.label));
                    return;
                  }
                  item.onClick?.();
                  onClose();
                }}
              >
                <span className="flex min-w-0 flex-col items-start gap-0.5">
                  <span>{item.label}</span>
                  {item.description && (
                    <span title={item.description} className="block max-w-56 truncate text-[0.7rem] font-normal leading-tight opacity-60">
                      {item.description}
                    </span>
                  )}
                </span>
                {hasChildren && !item.onClick && <span className="ml-2 opacity-60">▸</span>}
              </button>
              {hasChildren && item.onClick && (
                <button type="button" className="w-7 shrink-0 rounded hover:bg-base-content/10" aria-label={tr("contextMenu.options", item.label)} aria-expanded={open}
                  onClick={() => setOpenLabel(item.label)}>▸</button>
              )}
            </div>
            {open && (
              <ul
                className={`menu menu-xs absolute top-0 z-[110] min-w-56 max-w-72 flex-col rounded-md border border-base-300 bg-base-200 p-1 shadow-lg ${
                  flipLeft ? "right-full" : "left-full"
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <MenuItems items={item.children!} flipLeft={flipLeft} onClose={onClose} />
              </ul>
            )}
          </li>
        );
      })}
    </>
  );
}

/**
 * 最小限の右クリックメニュー。position:fixed で clientX/Y に出し、
 * 画面全体の透明バックドロップで外側クリック/スクロール/Escape を拾って閉じる。
 * `children` を持つ項目は hover（またはクリックのトグル）でフライアウトのサブメニューを開く
 * （ネストは 1 段のみを想定。深いネストが要るなら MenuItems の再帰で自然に増やせる）。
 */
export function ContextMenu({ x, y, items, onClose }: MenuState & { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  // サブメニューが画面右端で切れないよう、メニュー自体が画面右半分にあれば
  // フライアウトを左側に開く（1 メニューインスタンス内は一律の判定で十分）。
  const flipLeft = x > window.innerWidth / 2;

  return (
    <div className="fixed inset-0 z-[100]" onClick={onClose} onContextMenu={(e) => e.preventDefault()}>
      <ul
        className="menu menu-xs absolute min-w-40 max-w-64 rounded-md border border-base-300 bg-base-200 p-1 shadow-lg"
        style={{ left: Math.min(x, window.innerWidth - 256), top: Math.min(y, window.innerHeight - 8 - items.length * 28) }}
        onClick={(e) => e.stopPropagation()}
      >
        <MenuItems items={items} flipLeft={flipLeft} onClose={onClose} />
      </ul>
    </div>
  );
}

/**
 * 右クリックメニューのマウント管理フック。
 * consumer は `onContextMenu={(e) => open(e, items)}` を要素に付け、`element` を描画する。
 */
export function useContextMenu() {
  const [state, setState] = useState<MenuState | null>(null);

  const open = useCallback((e: React.MouseEvent, items: ContextMenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setState({ x: e.clientX, y: e.clientY, items });
  }, []);

  const close = useCallback(() => setState(null), []);

  const element: ReactNode = state ? (
    <ContextMenu x={state.x} y={state.y} items={state.items} onClose={close} />
  ) : null;

  // このメニューが（自分の行に対して）開いているか。呼び出し側は各行ごとに
  // useContextMenu() を 1 つずつ持つため、この状態はそのまま「自分の行が右クリック
  // メニューの対象になっているか」を表す。行のハイライト（context-target）に使う。
  return { open, close, element, isOpen: state !== null };
}

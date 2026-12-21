import { useState, type ReactNode } from "react";

/**
 * サイドバーの折りたたみ可能なセクション。
 * ヘッダは背景+下線+chevron で「見出し」として明確に区別し、
 * 中身はインデントして、あるセクションの項目群と次の見出しの境界を分かりやすくする。
 */
export function SidebarSection({
  title,
  count,
  defaultOpen = true,
  children,
}: {
  title: string;
  count?: number;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        className="flex items-center gap-1 border-b border-base-300 bg-base-300/40 px-2 py-1 text-[0.7rem] font-bold tracking-wide opacity-80 hover:bg-base-300/70"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="inline-block w-3 text-center opacity-70">{open ? "▾" : "▸"}</span>
        <span>{title}</span>
        {count !== undefined && (
          <span className="badge badge-xs badge-neutral ml-auto">{count}</span>
        )}
      </button>
      {open && (
        // 項目はインデント（左の細い区切り線 + 余白）して見出しと視覚的に分離。
        <div className="flex flex-col border-l border-base-300/60 py-1 pl-2 ml-2">{children}</div>
      )}
    </div>
  );
}

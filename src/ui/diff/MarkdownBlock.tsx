import { parseInline, parseMarkdownBlock, type InlineSegment, type MdBlockNode } from "./markdownDiff";

type ResolveLink = (href: string) => (() => void) | undefined;

function renderInline(segments: InlineSegment[], keyPrefix: string, resolveLink?: ResolveLink) {
  return segments.map((seg, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (seg.type) {
      case "bold":
        return <strong key={key}>{seg.text}</strong>;
      case "italic":
        return <em key={key}>{seg.text}</em>;
      case "code":
        return (
          <code key={key} className="rounded bg-base-300 px-1 py-0.5 text-[0.85em]">
            {seg.text}
          </code>
        );
      case "link": {
        const follow = resolveLink?.(seg.href);
        return follow
          ? <button key={key} type="button" className="link link-primary text-left" title={seg.href} onClick={follow}>{seg.text}</button>
          : <span key={key} className="text-primary underline" title={seg.href}>{seg.text}</span>;
      }
      case "text":
      default:
        return <span key={key}>{seg.text}</span>;
    }
  });
}

function renderBlockNode(node: MdBlockNode, keyPrefix: string, resolveLink?: ResolveLink) {
  const inline = (text: string, key = keyPrefix) => renderInline(parseInline(text), key, resolveLink);
  switch (node.kind) {
    case "heading": {
      const sizeClass =
        ["text-xl", "text-lg", "text-base", "text-base", "text-sm", "text-sm"][node.level - 1] ??
        "text-base";
      const headingClass = `${sizeClass} mb-1 mt-1 font-bold`;
      const Heading = (`h${node.level}`) as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return <Heading key={keyPrefix} className={headingClass}>{inline(node.text)}</Heading>;
    }
    case "hr":
      return <hr key={keyPrefix} className="my-2 border-base-300" />;
    case "code":
      return (
        <pre key={keyPrefix} className="my-1 overflow-x-auto rounded bg-base-300 p-2 text-xs">
          <code>{node.code}</code>
        </pre>
      );
    case "table":
      return (
        <div key={keyPrefix} className="my-1 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr>
                {node.headers.map((cell, i) => (
                  <th
                    key={`${keyPrefix}-h-${i}`}
                    className="border border-base-300 bg-base-200 px-2 py-1 font-semibold"
                    style={{ textAlign: node.alignments[i] ?? undefined }}
                  >
                    {inline(cell, `${keyPrefix}-h-${i}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row, rowIndex) => (
                <tr key={`${keyPrefix}-r-${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={`${keyPrefix}-r-${rowIndex}-${cellIndex}`}
                      className="border border-base-300 px-2 py-1 align-top"
                      style={{ textAlign: node.alignments[cellIndex] ?? undefined }}
                    >
                      {inline(cell, `${keyPrefix}-r-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "blockquote":
      // blockquote 自身の見た目(左ボーダー+italic)は diff タイントと独立。
      // 差分状態は親コンテナの背景色だけで表現するので、ここでは一切触らない。
      return (
        <blockquote
          key={keyPrefix}
          className="my-1 border-l-4 border-base-300 pl-2 italic opacity-80"
        >
          {node.lines.map((l, i) => (
            <p key={i}>{inline(l, `${keyPrefix}-${i}`)}</p>
          ))}
        </blockquote>
      );
    case "ul":
      return (
        <ul key={keyPrefix} className="my-1 list-disc pl-5">
          {node.items.map((it, i) => (
            <li key={i}>{inline(it, `${keyPrefix}-${i}`)}</li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol key={keyPrefix} className="my-1 list-decimal pl-5">
          {node.items.map((it, i) => (
            <li key={i}>{inline(it, `${keyPrefix}-${i}`)}</li>
          ))}
        </ol>
      );
    case "paragraph":
    default:
      return (
        <p key={keyPrefix} className="my-1 whitespace-pre-wrap">
          {inline(node.text, keyPrefix)}
        </p>
      );
  }
}

export function renderMarkdownBlock(raw: string, key: string, resolveLink?: ResolveLink) {
  return renderBlockNode(parseMarkdownBlock(raw), key, resolveLink);
}

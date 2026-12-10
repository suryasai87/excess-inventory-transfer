// A deliberately tiny, safe markdown renderer for context briefs: headings, bullet / numbered lists, paragraphs,
// **bold**, *italic* and `inline code`. It builds React elements only (no HTML strings, no dangerouslySetInnerHTML),
// so model output can never inject markup.
import { Fragment, ReactNode } from "react";

type Block =
  | { kind: "h"; level: 1 | 2 | 3 | 4; text: string }
  | { kind: "ul" | "ol"; items: { text: string; depth: number }[] }
  | { kind: "p"; text: string }
  | { kind: "hr" };

export function parseBlocks(src: string): Block[] {
  const lines = (src ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: "p", text: para.join(" ") });
    para = [];
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) { flush(); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line.trim());
    if (h) { flush(); out.push({ kind: "h", level: h[1]!.length as 1 | 2 | 3 | 4, text: h[2]!.replace(/\s*#+$/, "") }); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) { flush(); out.push({ kind: "hr" }); continue; }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const kind = /\d/.test(li[2]!) ? "ol" : "ul";
      const depth = Math.min(2, Math.floor(li[1]!.replace(/\t/g, "  ").length / 2));
      const last = out[out.length - 1];
      if (last && last.kind === kind) last.items.push({ text: li[3]!, depth });
      else out.push({ kind, items: [{ text: li[3]!, depth }] });
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out;
}

/** Inline spans: `code`, **bold**, *italic*. Unmatched markers stay literal (underscores never format: snake_case stays intact). */
export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("`")) nodes.push(<code key={k++} className="rounded bg-muted px-1 py-px font-mono text-[0.92em]">{t.slice(1, -1)}</code>);
    else if (t.startsWith("**")) nodes.push(<strong key={k++} className="font-semibold text-foreground">{renderInline(t.slice(2, -2))}</strong>);
    else nodes.push(<em key={k++}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const H_CLASS = { 1: "text-ui-lg font-bold", 2: "text-ui-md font-bold", 3: "text-ui-base font-bold", 4: "text-ui-sm font-bold uppercase tracking-wide text-muted-foreground" } as const;

export function SafeMarkdown({ text, className = "" }: { text: string; className?: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className={`space-y-2 text-ui-sm leading-relaxed ${className}`} data-testid="markdown">
      {blocks.map((b, i) => {
        if (b.kind === "h") {
          const Tag = (`h${Math.min(6, b.level + 2)}`) as "h3" | "h4" | "h5" | "h6";
          return <Tag key={i} className={`${H_CLASS[b.level]} pt-1`}>{renderInline(b.text)}</Tag>;
        }
        if (b.kind === "hr") return <hr key={i} className="border-border" />;
        if (b.kind === "p") return <p key={i}>{renderInline(b.text)}</p>;
        const List = b.kind === "ul" ? "ul" : "ol";
        return (
          <List key={i} className={`space-y-1 pl-5 ${b.kind === "ul" ? "list-disc" : "list-decimal"} marker:text-muted-foreground`}>
            {b.items.map((it, j) => (
              <li key={j} style={{ marginLeft: it.depth * 16 }}><Fragment>{renderInline(it.text)}</Fragment></li>
            ))}
          </List>
        );
      })}
    </div>
  );
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderInline(raw: string): string {
  let text = escapeHtml(raw);
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|\/[^\s)]*)\)/g,
    (_match, label: string, href: string) => {
      const external = /^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${href}"${external}>${label}</a>`;
    },
  );
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
  return text;
}

/** Safe minimal markdown: headings, paragraphs, bold, italic, links. Raw HTML is escaped. */
export function renderMarkdown(markdown: string): string {
  const blocks = markdown.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const html: string[] = [];
  for (const rawBlock of blocks) {
    const block = rawBlock.trim();
    if (block.length === 0) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(block);
    if (heading && !block.includes("\n")) {
      const level = heading[1]!.length;
      html.push(`<h${level}>${renderInline(heading[2]!)}</h${level}>`);
      continue;
    }
    html.push(`<p>${renderInline(block).replace(/\n/g, "<br>")}</p>`);
  }
  return html.join("\n");
}

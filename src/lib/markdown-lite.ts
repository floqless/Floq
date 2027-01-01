const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Where a bare address ends: punctuation after it, and a closing bracket it never opened, belong to the sentence. */
export function addressEnd(address: string): number {
  let end = address.length;
  for (;;) {
    const last = address[end - 1];
    if (last && /[.,;:!?'*_~]/.test(last)) { end--; continue; }
    const open = last === ")" ? "(" : last === "]" ? "[" : null;
    if (open && address.slice(0, end).split(last!).length > address.slice(0, end).split(open).length) { end--; continue; }
    return end;
  }
}
const anchor = (href: string, text: string) => `<a href="${href}" rel="noopener noreferrer" target="_blank">${text}</a>`;

/** Links and code first, out of reach of the marks around them; bare addresses become links too. */
function renderInline(raw: string, projectId?: string | null): string {
  const kept: string[] = [];
  const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
  let s = esc(raw.replace(/[\u0000-\u0002]/g, ""));
  s = s.replace(/`([^`]+)`/g, (_, code: string) => keep(`<code>${code}</code>`));
  // Only produce inert placeholders. The chat resolves paths through the project's artifact API.
  if (projectId) {
    // Local references stay scoped to this chat's project. Never send a drive path to the OS.
    s = s.replace(/(?<!!)\[([^\]\n\x00]+)\]\(((?:[a-z]:[\\/]|\/)(?:[^\n()\x00]|\([^()\n]*\))+)\)/gi,
      (original, label: string, absolute: string) => {
        const path = absolute.replace(/\\/g, "/");
        const marker = "/artifacts/" + projectId.toLowerCase() + "/";
        const start = path.toLowerCase().lastIndexOf(marker);
        if (start < 0) return original;
        const tail = path.slice(start + marker.length);
        const position = /(?::|#L)([1-9]\d{0,8})(?::\d+)?$/.exec(tail);
        const relative = (position ? tail.slice(0, position.index) : tail).replace(/%20/g, " ");
        if (relative.split("/").some(part => !part || part === "." || part === ".." || /[:%\u0000-\u001f]/.test(part))) return original;
        return keep('<span data-artifact-file="' + relative + '" data-label="' + label + '" data-line="' + (position?.[1] ?? "") + '"></span>');
      });
    s = s.replace(/!\[([^\]\n]*)\]\(<?((?:[a-z]:[\\/]|\/)[^\n<>]*?\.(?:png|jpe?g|gif|webp|avif|bmp))>?\)/gi,
      (original, alt: string, absolute: string) => {
        const path = absolute.replace(/\\/g, "/");
        const marker = "/artifacts/" + projectId.toLowerCase() + "/";
        const start = path.toLowerCase().lastIndexOf(marker);
        if (start < 0) return original;
        const relative = path.slice(start + marker.length);
        if (relative.split("/").some(part => !part || part === "." || part === ".." || /[:%\u0000-\u001f]/.test(part))) return original;
        return keep(`<span data-artifact-image="${relative}">${alt || relative}</span>`);
      });
  }
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, text: string, href: string) => `${keep(anchor(href, "").slice(0, -4))}\u0001${text}\u0002`);
  // In escaped text an address ends at a quote or an angle bracket.
  s = s.replace(/\u0001[^\u0002]*\u0002|https?:\/\/(?:(?!&(?:lt|gt|quot);)[^\s\u0000-\u0002|])+/g, (found) => {
    if (found[0] === "\u0001") return found; // the words of a written link
    const end = addressEnd(found);
    return end > "https://".length ? keep(anchor(found.slice(0, end), found.slice(0, end))) + found.slice(end) : found;
  });
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[\s(])\*([^*\s](?:[^*]*?[^*\s])?)\*(?=$|[\s).,;:!?])/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]!).replace(/\u0001/g, "").replace(/\u0002/g, "</a>");
}

/** Cells of a GFM table row: outer pipes optional, "\\|" is a literal pipe. */
function cells(row: string): string[] {
  const t = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const isTableStart = (lines: string[], i: number) => lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-");

/** Small markdown subset to HTML. All input is escaped first, and only http(s) links are produced, so the output needs no further sanitizing. */
/** `breaks`: a single newline inside a paragraph is a line break (chat messages), instead of a space. */
export function markdownToHtml(src: string, options: { breaks?: boolean; copyCode?: boolean; projectId?: string | null } = {}): string {
  const inline = (raw: string) => renderInline(raw, options.projectId);
  const out: string[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      const block = `<pre><code>${esc(code.join("\n"))}</code></pre>`;
      out.push(options.copyCode
        ? `<div class="chat-code"><button type="button" data-copy-code aria-live="polite">Copy code</button>${block}</div>`
        : block);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      for (; i < lines.length && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/).test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""))}</li>`);
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) quote.push(lines[i].replace(/^>\s?/, ""));
      out.push(`<blockquote>${inline(quote.join(" "))}</blockquote>`);
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = cells(line), align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
      const at = (k: number) => (align[k] ? ` style="text-align:${align[k]}"` : "");
      const rows: string[] = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) {
        const c = cells(lines[i]);
        rows.push(`<tr>${head.map((_, k) => `<td${at(k)}>${inline(c[k] ?? "")}</td>`).join("")}</tr>`);
      }
      out.push(`<div class="md-table"><table><thead><tr>${head.map((h, k) => `<th${at(k)}>${inline(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|>\s?|\s*[-*+]\s+|\s*\d+\.\s+)/.test(lines[i]) && !isTableStart(lines, i); i++) para.push(lines[i]);
    if (!para.length) { para.push(lines[i]); i++; }
    out.push(`<p>${para.map(inline).join(options.breaks ? "<br>" : " ")}</p>`);
  }
  return out.join("\n");
}

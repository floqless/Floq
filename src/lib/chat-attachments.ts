export interface ChatAttachment { id: string; name: string }

// Only decode the trailing list written by withPaths. Never use a message path for I/O.
export function splitChatAttachments(body: string): { text: string; files: ChatAttachment[] } {
  const plain = { text: body, files: [] };
  const marker = "Attached files:\n";
  const normalized = body.replace(/\r\n/g, "\n").trimEnd();
  const start = normalized.lastIndexOf(marker);
  if (start < 0 || (start && normalized[start - 1] !== "\n")) return plain;
  const files: ChatAttachment[] = [];
  for (const line of normalized.slice(start + marker.length).split("\n")) {
    if (!line.startsWith("'") || !line.endsWith("'")) return plain;
    const path = line.slice(1, -1).replace(/'\\''|'''/g, "'");
    const match = /[\\/]\.floq[\\/]attachments[\\/]([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})[\\/]([^\\/\x00-\x1f\x7f]+)$/i.exec(path);
    if (!match || match[2] === "." || match[2] === "..") return plain;
    files.push({ id: match[1], name: match[2] });
  }
  return { text: normalized.slice(0, start).trimEnd(), files };
}

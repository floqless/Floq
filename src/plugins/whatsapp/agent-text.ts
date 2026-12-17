/** Agents sometimes send "\n" as two characters (escaped in a shell argument): turn those into real line breaks. */
export function normalizeAgentText(body: string): string {
  return !body.includes("\n") && /\\n/.test(body) ? body.replace(/\\n/g, "\n") : body;
}

/** Messages relayed between agents carry a "[Message from agent NAME (session ID)] … (Reply path: …)" wrapper; show the text and who sent it. */
export function splitRelayedMessage(body: string): { from: string | null; text: string } {
  const head = /^\[Message from agent (.+?) \(session [0-9a-f-]{36}\)\]\s*/i.exec(body);
  if (!head) return { from: null, text: body };
  const text = body.slice(head[0].length).replace(/\s*\(Reply path: [^)]*\)\s*$/i, "").trim();
  return { from: head[1], text };
}


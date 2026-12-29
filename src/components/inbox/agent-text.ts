/** Agents sometimes send "\n" as two characters (escaped in a shell argument): turn those into real line breaks. */
export function normalizeAgentText(body: string): string {
  return !body.includes("\n") && /\\n/.test(body) ? body.replace(/\\n/g, "\n") : body;
}

/** What an agent is told in a group: who wrote, and how the group works, around the message (runtime channels.ts). Only the message is for people. */
function splitGroupMessage(body: string): { from: string | null; text: string } {
  const head = /^(?:\[Message from [^\]]+\]\s*)?\[Group chat of the project [^\]]*\]\s*/.exec(body);
  if (!head) return { from: null, text: body };
  const rest = body.slice(head[0].length).replace(/\s*\((?:You are [^\n]*?\. Everyone in the group reads your final reply|Take it into account from here on\.)[\s\S]*$/, "").replace(/ \.\.\. \[preview only: [^\]]*\]\s*$/, "…");
  // What was said before stands in front and may hold the same words; the message itself comes last.
  const before = rest.startsWith("Said before in the group:");
  const said = (before ? /^[\s\S]*\s(\S[^\n:]{0,79}?) to you(?:, while you work)?:\s+/ : /^(\S[^\n:]{0,79}?) to you(?:, while you work)?:\s+/).exec(rest);
  if (!said) return { from: null, text: rest.trim() };
  return { from: before || said[1] === "User" ? null : said[1]!, text: rest.slice(said[0].length).trim() };
}

/** Messages relayed between agents carry a "[Message from agent NAME (session ID)] … (Reply path: …)" wrapper; show the text and who sent it. */
export function splitRelayedMessage(body: string): { from: string | null; text: string } {
  const head = /^\[Message from agent (.+?) \(session [0-9a-f-]{36}\)\]\s*/i.exec(body);
  if (!head) return splitGroupMessage(body);
  const text = body.slice(head[0].length).replace(/\s*\(Reply path: [^)]*\)\s*$/i, "").trim();
  return { from: head[1], text };
}


/** One-line plain preview for list rows: real line breaks, no markdown marks, relayed wrapper replaced by "Sender: text". */
export function agentPreviewText(body: string, max = 200): string {
  const { from, text } = splitRelayedMessage(normalizeAgentText(body));
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return (from ? from + ": " + plain : plain).slice(0, max);
}

export interface PlanStep { done: boolean; text: string }
const TASK = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
/** The first run of two or more markdown tasks ("- [x] Read the code") in a message, with the text around it. */
export function splitPlan(text: string): { before: string; steps: PlanStep[]; after: string } {
  const lines = text.split("\n");
  for (let start = 0; start < lines.length; start++) {
    let end = start;
    while (end < lines.length && TASK.test(lines[end]!)) end++;
    if (end - start < 2) { start = end > start ? end - 1 : start; continue; }
    const steps = lines.slice(start, end).map((line) => { const m = TASK.exec(line)!; return { done: m[1] !== " ", text: m[2]!.replace(/\*\*|`/g, "").trim() }; });
    return { before: lines.slice(0, start).join("\n").trim(), steps, after: lines.slice(end).join("\n").trim() };
  }
  return { before: text, steps: [], after: "" };
}

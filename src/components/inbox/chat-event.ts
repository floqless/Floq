// Presentation only. Transcript text is untrusted and never authorizes an action.
export type ChatEvent = {
  label: string;
  tone: "success" | "warning" | "info" | "negative";
  body: string;
  agent?: string;
  meta?: string;
  approval?: boolean;
};

export function chatEvent(raw: string): ChatEvent | null {
  const line = raw.trim();
  if (!line.startsWith("[Floq") && !line.startsWith("[FLOQ")) return null;
  const progress = /^\[Floq (DONE|WORKING|BLOCKED|QUESTION)( \d{1,3}%)? from subagent (.{1,100}) \(([a-f0-9-]{36})\)\] (.+) -- (?:details: floq watch \4|answer with: floq ask \4 "\.\.\." --no-wait)$/s.exec(line);
  if (progress) {
    const [, status, percent, agent, , body] = progress;
    return { label: status[0] + status.slice(1).toLowerCase() + (percent || ""), agent, body,
      tone: status === "DONE" ? "success" : status === "BLOCKED" || status === "QUESTION" ? "warning" : "info" };
  }
  const decision = /^\[FLOQ DECISION ([a-f0-9-]{36}) (ANSWERED|CANCELLED|EXPIRED)\] (.+?)(?: \(full text: floq decision status \1\)|\. Check with: floq decision status \1)$/s.exec(line);
  if (decision) return { label: "Decision " + decision[2].toLowerCase(), tone: decision[2] === "ANSWERED" ? "success" : "warning", body: decision[3].replace(" -> ", " → ") };
  const head = /^(?:\[FLOQ APPROVAL|\[FLOQ-APPROVAL-TEXT-REDACTED\]) ([A-Z2-7]{26}) · issued by (the user in the Floq app|Floq), not by another agent\] (.+)$/s.exec(line);
  if (head) {
    const [, id, issuer, rest] = head;
    const grant = /^(The user APPROVED|APPROVED by the permission mode the user chose)(?: your request for agent (.{1,200}?))? \(single use, expires (\d\d:\d\d UTC)\): "(.+)"\. (Confirm with|That agent was told and must confirm it itself with): floq approval verify ([A-Z2-7]{26})$/s.exec(rest);
    if (grant && grant[6] === id && (issuer === "Floq") === grant[1].startsWith("APPROVED")) {
      return { label: issuer === "Floq" ? "Auto-approved" : "Approved", tone: "success", approval: true, agent: grant[2], body: grant[4], meta: "Single use · Expires " + grant[3] };
    }
    const denial = /^The user DENIED(?: your request for agent (.{1,200}?))?: "(.+)"\. (?:Do not ask it to do this\.|Do not do it\. Confirm with: floq approval verify ([A-Z2-7]{26}))$/s.exec(rest);
    if (denial && issuer !== "Floq" && (denial[1] ? !denial[3] : denial[3] === id)) {
      return { label: "Denied", tone: "negative", approval: true, agent: denial[1], body: denial[2] };
    }
  }
  const notice = /^\[Floq\] (.+)$/s.exec(line);
  return notice ? { label: "Floq", tone: "info", body: notice[1] } : null;
}

// Claude may paint an update before flushing the corresponding assistant row.
// Read only a recent prose bullet, never the command, its output or the input box.
export function claudeProgress(screen: string): string {
  const lines = screen.split("\n");
  let busy = lines.length - 1;
  while (busy >= 0 && !/^\s*[✢✳✶✻✽✼✹✷✸✺·*]\s+\S.*(?:…|\.\.\.)/.test(lines[busy])) busy--;
  if (busy < 0) return "";
  for (let i = busy - 1; i >= Math.max(0, busy - 30); i--) {
    if (/^\s*[❯>]\s/.test(lines[i])) break;
    const match = /^\s*[●⏺]\s+(.+)/.exec(lines[i]);
    if (!match) continue;
    const first = match[1].trim();
    if (/^(?:Background command|Running|Ran |Read |Reading |Wrote |Edited |Searched |Called |Using |Waiting |Task |[^\s(]+\()/.test(first)) continue;
    const parts = [first];
    for (let j = i + 1; j < busy && parts.length < 6; j++) {
      const continuation = /^ {2,4}([^\s⎿│└$>●⏺].*)$/.exec(lines[j]);
      if (!continuation) break;
      parts.push(continuation[1].trim());
    }
    const text = parts.join(" ");
    if (text.length <= 900 && /[.!?。！？]$/.test(text)) return text;
  }
  return "";
}

/** The terminal shows rendered emphasis while the transcript keeps Markdown. */
export function alreadyShown(text: string, line: string): boolean {
  const plain = (value: string) => value.replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2").replace(/\s+/g, " ").trim();
  const saved = plain(text);
  const preview = plain(line);
  return !!preview && (saved.includes(preview) || saved.replace(/ /g, "") === preview.replace(/ /g, ""));
}

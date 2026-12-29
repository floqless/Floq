import type { BotState } from "@/lib/bots";

const PILL: Partial<Record<BotState, [text: string, tone?: "wait" | "good" | "bad"]>> = {
    request: ["Waiting for you", "wait"], question: ["Waiting for you", "wait"], working: ["Working", "good"], starting: ["Starting"], failed: ["Stopped", "bad"], dismissed: ["Dismissed"],
};
/** Nothing is shown for a bot that is simply ready. */
export function StatePill({ state }: { state: BotState }) {
    const [text, tone] = PILL[state] ?? [];
    return text ? <span className="bot-pill" data-tone={tone}>{text}</span> : null;
}

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { BOTS_CAPABILITY, NO_FINISHES, botRow, settleBlank, trackFinishes, type Finishes } from "@/lib/bots";
import { subscribeConnect, subscribeFrames } from "@/lib/runtime/event-frames";
import type { RuntimeClient } from "@/lib/runtime/client";
import { readStartup, writeStartup } from "@/lib/runtime/startup-cache";
import type { Bot, RuntimeInfo, SessionSummary } from "@/lib/runtime/types";

/** The user's bots, plus which bot is being edited and which conversation is open. One list for the sidebar, avatars, dialogs and pages. */
export interface BotsState {
  bots: Bot[];
  /** null until the runtime said what it can do; false on older runtimes, where bots are not shown at all. */
  supported: boolean | null;
  /** True once the runtime answered for the organization that is open. Bots shown before that come from the last visit. */
  loaded: boolean;
  error: string | null;
  /** Bot whose page shows the form instead of the chat. */
  editing: string | null;
  /** Open conversation per bot. null: the start of a new one; absent: the latest. */
  open: Record<string, string | null>;
}

const INITIAL: BotsState = { bots: [], supported: null, loaded: false, error: null, editing: null, open: {} };
let state = INITIAL;
/** Counts local writes and organization changes, so an older answer never replaces newer data. */
let revision = 0;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function set(next: Partial<BotsState>) {
  state = { ...state, ...next };
  for (const fn of [...listeners]) fn();
}

export const useBots = (): BotsState => useSyncExternalStore(subscribe, () => state, () => INITIAL);
/** Seed of the avatar for a session: its bot's, or its own id. */
export const useAvatarSeed = (session: { id: string; botId?: string | null }): string =>
  useSyncExternalStore(subscribe, () => (session.botId ? state.bots.find((b) => b.id === session.botId)?.avatarSeed : undefined) ?? session.id, () => session.id);

export const editBot = (botId: string | null) => { if (state.editing !== botId) set({ editing: botId }); };
/** Words to say first in a bot's next new conversation, chosen before its page opened. Read once. */
const firstWords = new Map<string, string>();
export const setFirstWords = (botId: string, text: string) => { firstWords.set(botId, text); };
export const takeFirstWords = (botId: string): string => { const text = firstWords.get(botId) ?? ""; firstWords.delete(botId); return text; };
/** Which conversation the bot's page shows. Call before navigating there. */
export const showConversation = (botId: string, sessionId: string | null) => set({ open: { ...state.open, [botId]: sessionId } });

let blank: ReadonlyMap<string, ReadonlySet<string>> = new Map();
let finishes: Finishes = NO_FINISHES;
/** Chats that finished while the user was elsewhere. */
export const useFinishedChats = (): ReadonlySet<string> => useSyncExternalStore(subscribe, () => finishes.finished, () => NO_FINISHES.finished);
/** `botOnScreen`: the bot whose page is open. The page shows the chosen conversation, or the one its state is about. */
export function noteSessions(sessions: readonly SessionSummary[], botOnScreen: string | null): void {
  const settled = settleBlank(state.open, blank, sessions, botOnScreen);
  blank = settled.blank;
  if (settled.open !== state.open) set({ open: settled.open });
  const bot = state.bots.find((b) => b.id === botOnScreen);
  const chosen = bot && state.open[bot.id];
  const viewing = !bot || chosen === null || document.visibilityState === "hidden" ? null : chosen ?? botRow(bot, sessions, { requests: new Set(), questions: new Set() }).focus?.id ?? null;
  const next = trackFinishes(finishes, sessions, viewing);
  if (next === finishes) return;
  finishes = next;
  set({});
}

let cache: (() => void) | null = null;
function setBots(bots: Bot[]) { revision++; set({ bots }); cache?.(); }
export const putBot = (bot: Bot) => setBots(state.bots.some((b) => b.id === bot.id) ? state.bots.map((b) => (b.id === bot.id ? bot : b)) : [...state.bots, bot]);
export const dropBot = (id: string) => setBots(state.bots.filter((b) => b.id !== id));

let reload: () => void = () => undefined;
export const reloadBots = () => reload();

/** Keeps the list in step with the runtime: at start, when the organization changes, on a "bots" event, after a reconnect and when the window gets focus. Mount once. */
export function useBotsSync(client: RuntimeClient | null, info: RuntimeInfo | null, organizationId: string | null): void {
  const supported = info ? Boolean(info.server.capabilities?.includes(BOTS_CAPABILITY)) : null;
  const scope = useMemo(() => client?.startupScope ?? null, [client]);

  useEffect(() => {
    revision++;
    const saved = supported === false || !organizationId ? null : readStartup<Bot[]>(scope, `bots:${organizationId}`);
    set({ ...INITIAL, supported, bots: Array.isArray(saved) ? saved : [] });
    cache = organizationId ? () => writeStartup(scope, `bots:${organizationId}`, state.bots) : null;
    if (!client || !supported || !organizationId) return;
    let stopped = false;
    let running = false;
    let again = false;
    const load = async () => {
      if (running) { again = true; return; }
      running = true;
      const started = revision;
      try {
        const bots = await client.bots();
        if (stopped) return;
        if (started === revision) { set({ bots, loaded: true, error: null }); cache?.(); }
        else again = true;
      } catch (error) {
        if (!stopped) set({ error: error instanceof Error ? error.message : String(error) });
      } finally {
        running = false;
        if (again && !stopped) { again = false; void load(); }
      }
    };
    reload = () => void load();
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    const offFrames = subscribeFrames((frame) => { if ((frame as { type?: unknown } | null)?.type === "bots") void load(); });
    const offConnect = subscribeConnect(() => void load());
    return () => {
      stopped = true;
      reload = () => undefined;
      window.removeEventListener("focus", onFocus);
      offFrames();
      offConnect();
    };
  }, [client, scope, supported, organizationId]);
}

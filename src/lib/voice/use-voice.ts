import { useEffect, useRef, useSyncExternalStore } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useRuntime } from '@/lib/runtime/store';
import { useNotifications } from '@/components/notifications/notifications-provider';
import { sendToTargets } from '@/components/canvas/canvas-send';
import { confirmAutoApprove } from '@/components/agents/auto-approve-confirm';
import { useUsableProviders } from '@/components/agents/use-usable-providers';
import { agentName, botConversations } from '@/lib/bots';
import { useBots } from '@/lib/bots-store';
import type { CreateSessionInput, SessionSummary } from '@/lib/runtime/types';
import { GENERAL_AGENT_ROLE, type VoiceController, type VoiceTarget } from './contract';
import { answerTo, matchVoiceReplyNotification } from './engine-utils';
import { voiceEngine, type VoiceHost } from './engine';

/** The voice engine as a React value. Any window may read it, but only the main window runs it (useVoiceHost). */
export function useVoice(): VoiceController {
  const engine = voiceEngine();
  useSyncExternalStore(engine.subscribe, engine.getVersion);
  return {
    settings: engine.settings,
    update: p => engine.update(p),
    state: engine.state,
    models: engine.models,
    downloadModels: () => engine.downloadModels(),
    deleteModels: () => engine.deleteModels(),
    voices: engine.voices,
    testVoice: () => engine.testVoice(),
    startManual: () => { void engine.startManual(false); },
    warnings: engine.warnings,
  };
}

/**
 * Mounted once by the main window's island bridge: gives the engine its way to the runtime (send a request, find the
 * agent's "Voice reply" notification), starts it, and binds the push-to-talk shortcut.
 */
export function useVoiceHost() {
  const runtime = useRuntime();
  const notifications = useNotifications();
  const rt = useRef(runtime); rt.current = runtime;
  const nt = useRef(notifications); nt.current = notifications;
  const { bots } = useBots();
  const bt = useRef(bots); bt.current = bots;
  const { usable } = useUsableProviders();
  const us = useRef(usable); us.current = usable;
  const engine = voiceEngine();
  useSyncExternalStore(engine.subscribe, engine.getVersion);

  useEffect(() => {
    const host: VoiceHost = {
      async send(text: string, target: VoiceTarget) {
        const r = rt.current, client = r.client;
        if (!client) return null;
        const wake = async (s: SessionSummary) => { r.upsertSession(await client.resumeSession(s.id)); };
        const deliver = async (session: SessionSummary, name: string) => {
          const all = () => [...rt.current.sessions, ...rt.current.voiceSessions];
          const sent = await sendToTargets({ client, targets: [session], text, wake, quiet: true, getSession: id => all().find(s => s.id === id) });
          if (!sent.delivered.length) throw new Error(sent.failed[0]?.error ?? 'The message was not delivered.');
          return { id: session.id, title: name };
        };
        const start = async (input: CreateSessionInput, name: string) => {
          if (!(await confirmAutoApprove(client, input.provider))) return null;
          const session = await client.createSession({ ...input, prompt: text });
          r.upsertSession(session);
          return { id: session.id, title: name };
        };
        if (target.kind === 'bot') {
          const bot = bt.current.find(b => b.id === target.id);
          if (!bot) throw new Error('This bot is no longer there. Choose another one in Settings, Voice.');
          const last = botConversations(bot.id, r.sessions).find(s => s.state !== 'failed' && s.state !== 'exited');
          return last ? deliver(last, bot.name) : start({ provider: bot.provider, botId: bot.id }, bot.name);
        }
        if (target.kind === 'last') {
          const session = r.sessions.find(s => s.id === r.selectedId);
          return session ? deliver(session, agentName(session, bt.current)) : null;
        }
        // The voice assistant: one conversation, made the first time and again when it runs on something else now.
        const name = engine.settings.name.trim() || 'Floq';
        const chosen = engine.settings.assistant;
        const provider = chosen?.provider ?? us.current[0];
        const found = r.voiceSessions.filter(s => !s.archived && s.state !== 'exited' && s.state !== 'failed' && (!chosen || (s.provider === chosen.provider && (s.model ?? null) === chosen.model)))
          .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
        if (found) return deliver(found, name);
        if (!provider) throw new Error('No provider is connected. Connect Claude, Codex or another one in Settings, Accounts.');
        return start({ provider, lead: true, model: chosen?.model ?? 'auto', title: name, role: GENERAL_AGENT_ROLE }, name);
      },
      async answer(sessionId, transcript, sentAt) {
        const client = rt.current.client;
        if (!client) return null;
        const record = await client.agentTranscript(sessionId, { depth: 1 });
        if (record.state !== 'ok' || record.status === 'working') return null;
        // The clock of the runtime may differ a little from this one.
        return answerTo(record.entries, transcript, sentAt - 30_000);
      },
      findReply: (sessionId, sentAt) => matchVoiceReplyNotification(nt.current.items, sessionId, sentAt),
      markRead: id => { nt.current.markRead([id]); },
    };
    engine.start(host);
  }, [engine]);

  const { enabled, pushToTalk } = engine.settings;
  useEffect(() => {
    if (!enabled || !pushToTalk || !isTauri()) return;
    let live = true, registered = false;
    void import('@tauri-apps/plugin-global-shortcut').then(({ register }) => register(pushToTalk, e => {
      if (!live) return;
      if (e.state === 'Pressed') engine.intent('push-start');
      else if (e.state === 'Released') engine.intent('push-stop');
    })).then(() => { registered = true; if (!live) void import('@tauri-apps/plugin-global-shortcut').then(m => m.unregister(pushToTalk)); })
      .catch(() => { /* taken by another app: Settings shows the shortcut, the island still works */ });
    return () => { live = false; if (registered) void import('@tauri-apps/plugin-global-shortcut').then(m => m.unregister(pushToTalk)).catch(() => undefined); };
  }, [engine, enabled, pushToTalk]);

  return engine;
}

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useRuntime } from '@/lib/runtime/store';
import { useNotifications } from '@/components/notifications/notifications-provider';
import { GENERAL_AGENT_ROLE, type VoiceController, type VoiceTarget } from './contract';
import { matchVoiceReplyNotification } from './engine-utils';
import { voiceEngine, type VoiceHost } from './engine';

/** Stand-in for the runtime's "general" role prompt, for a runtime that predates the role. */
const GENERAL_AGENT_BRIEF = [
  'ROLE: General agent. You are the user\'s personal assistant across ALL their Floq projects, not tied to one; the user often talks to you by voice from the island.',
  'Look around first and whenever a request depends on current state: `floq projects`, `floq list`, `floq top --once`, `floq memory search "<topic>"`.',
  'Answer questions about any project from that context. Send work to the right project instead of doing it yourself: `floq ask <UUID> "..." --no-wait` to that project\'s orchestrator or agent, or `floq orchestrator spawn "Name" --task "..." --project NAME`. Do not edit a project\'s code yourself and never approve anything for the user.',
  'A request ending with "[voice request from the island]" was spoken: act on it, then answer in 1-2 short plain sentences in the user\'s language with the `floq notify` command the request gives; the island reads it aloud.',
].join('\n');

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
  const engine = voiceEngine();
  useSyncExternalStore(engine.subscribe, engine.getVersion);

  useEffect(() => {
    const host: VoiceHost = {
      async send(text: string, target: VoiceTarget) {
        const r = rt.current, list = r.sessions;
        if (target.kind === 'general') {
          if (!r.client) return null;
          // The General agent: one project-less lead session with the "general" role. Reuse the live one (newest first),
          // wake a sleeping one, or start it with the request as its first prompt.
          const name = engine.settings.name.trim() || 'Floq';
          // A runtime older than the "general" role cannot create it (see the fallback below): those agents are the project-less, role-less lead named after the assistant.
          const found = list.filter(s => (s.role === GENERAL_AGENT_ROLE || (!s.role && s.title === name && s.provider === 'claude')) && !s.projectId && !s.archived && s.state !== 'exited' && s.state !== 'failed')
            .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'))[0];
          if (!found) {
            const base = { provider: 'claude' as const, lead: true, model: 'auto', title: name };
            try {
              const created = await r.client.createSession({ ...base, role: GENERAL_AGENT_ROLE, prompt: text });
              return { id: created.id, title: created.title };
            } catch (error) {
              // The runtime does not know the "general" role yet (it has not been updated): start the same assistant without the preset, with its brief in the first prompt.
              if (!/role must be one of|invalid_role/i.test(error instanceof Error ? error.message : String(error))) throw error;
              const created = await r.client.createSession({ ...base, prompt: GENERAL_AGENT_BRIEF + '\n\n' + text });
              return { id: created.id, title: created.title };
            }
          }
          if (found.state === 'sleeping') { await r.client.resumeSession(found.id); await r.client.waitSessionReady(found.id); }
          await r.client.sendInput(found.id, text.replace(/[\r\n]+/g, ' '));
          await new Promise(res => setTimeout(res, 180));
          await r.client.sendInput(found.id, '\r');
          return { id: found.id, title: found.title };
        }
        const session = target.kind === 'session' ? list.find(s => s.id === target.id)
          : target.kind === 'last' ? list.find(s => s.id === r.selectedId)
          : list.find(s => s.projectId === r.activeProjectId && s.role === 'orchestrator') ?? list.find(s => s.id === r.selectedId) ?? list.find(s => s.projectId === r.activeProjectId);
        if (!session || !r.client) return null;
        // Text first, Enter a moment later: an agent TUI that sees text and Enter in one burst may take the Enter as part of a paste.
        await r.client.sendInput(session.id, text.replace(/[\r\n]+/g, ' '));
        await new Promise(res => setTimeout(res, 180));
        await r.client.sendInput(session.id, '\r');
        return { id: session.id, title: session.title };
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

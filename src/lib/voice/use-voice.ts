import { useEffect, useRef, useSyncExternalStore } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useRuntime } from '@/lib/runtime/store';
import { useNotifications } from '@/components/notifications/notifications-provider';
import { GENERAL_AGENT_ROLE, type VoiceController, type VoiceTarget } from './contract';
import { matchVoiceReplyNotification } from './engine-utils';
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
          const found = list.filter(s => s.role === GENERAL_AGENT_ROLE && !s.projectId && !s.archived && s.state !== 'exited' && s.state !== 'failed')
            .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'))[0];
          if (!found) {
            const created = await r.client.createSession({ provider: 'claude', role: GENERAL_AGENT_ROLE, lead: true, model: 'auto', title: engine.settings.name.trim() || 'Floq', prompt: text });
            return { id: created.id, title: created.title };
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

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { acceptSnapshot, validAnswers, initials, safeAvatar, safeMedia, MAX_REPLY_CHARS, groupAttentionItems, type AttentionGroup, type AttentionItem, type DecisionAnswer, type IslandAudioOp, type IslandAudioState, type IslandIntent, type IslandSnapshot } from '@/lib/island-contract';
import { IconShieldQuestion, IconMessageQuestion, IconChevronLeft, IconChevronRight, IconCheck, IconLoader2, IconX, IconSend2, IconPlayerPlayFilled, IconMicrophone, IconPlayerStopFilled, IconAlertTriangle } from '@/components/icons';
import type { IslandVoiceState, IslandVoiceOp } from '@/lib/voice/contract';
import { riskLevel, RISK_LABEL, actorLabel } from '@/lib/approval-format';
import type { DecisionView } from '@/lib/runtime/types';
import { levelMeta } from '@/components/notifications/level';
import type { AppNotification } from '@/lib/notifications';
import { useIslandLayout } from './use-island-layout';
import { IslandAudio } from './island-audio';
import { islandLog } from './island-log';
import { createAnswerGuard } from '@/lib/answer-guard';
import { chooseCard, chooseGroup, ENDED_CARD_MS } from '@/lib/island-card';
import { robotAvatarSvg } from '@/lib/robot-avatar';
import { ISLAND_BUBBLE_MS, ISLAND_HOVER_OPEN_MS, ISLAND_LEAVE_GRACE_MS, leavingPillRect, pillGeometry } from '@/lib/island-motion';

const send = (intent: IslandIntent) => invoke('island_intent', { intent });
/** What the user just answered: shown as a short colored result state instead of falling back to the stale "N waiting" pill. */
type Outcome = { id: string; kind: 'accepted' | 'refused' | 'sent'; title: string; label?: string };
const OUTCOME_LABEL: Record<Outcome['kind'], string> = { accepted: 'Accepted', refused: 'Refused', sent: 'Sent' };
/** The result is held this long (independent of hover), then fades out over OUTCOME_FADE_MS. Hold + fade must stay under EMPTY_DEFER_AFTER_ANSWER_MS so the OS window is still there. */
const OUTCOME_HOLD_MS = 2600;
const OUTCOME_FADE_MS = 400;
function OutcomeMark({ kind }: { kind: Outcome['kind'] }) {
  return <svg className="island-result-svg" viewBox="0 0 48 48" aria-hidden="true"><circle className="island-result-ring" cx="24" cy="24" r="20"/>{kind === 'refused' ? <path className="island-result-glyph" d="M17 17 L31 31 M31 17 L17 31"/> : <path className="island-result-glyph" d="M15 25 L21.5 31.5 L33 18"/>}</svg>;
}
function NotificationCard({ notification, send: dispatch }: { notification: AppNotification; send: (action: 'dismiss' | 'open') => void }) {
  const { Icon, label } = levelMeta[notification.level];
  return <div className="island-notification" data-level={notification.level}>
    <div className="island-card-header">
      <span className="island-badge island-level-badge" aria-hidden="true"><Icon size={20}/></span>
      <button type="button" className="island-notification-main" onClick={() => dispatch('open')} aria-label={`${label}: ${notification.title}. Open in Floq`}>
        <span className="island-notification-kind">{label}{notification.sessionName ? ` · ${notification.sessionName}` : ''}</span>
        <strong className="island-notification-title">{notification.title}</strong>
        {notification.body && <span className="island-notification-body">{notification.body}</span>}
      </button>
      <div className="island-header-actions">
        {notification.action && <button type="button" className="primary island-notification-action" onClick={() => dispatch('open')}>{notification.action.label}</button>}
        <button type="button" className="island-circle" aria-label="Dismiss notification" onClick={() => dispatch('dismiss')}><IconX size={18}/></button>
      </div>
    </div>
  </div>;
}
/** Voice ("olá floq"): everything runs in the main window; the island shows the request in progress and sends the user's edits back as intents. */
const VOICE_HIDDEN: ReadonlySet<string> = new Set(['off', 'idle']);
const isVoiceShown = (voice: IslandVoiceState | undefined): voice is IslandVoiceState => !!voice && !VOICE_HIDDEN.has(voice.phase) && (voice.phase !== 'loading' || !!voice.manual);
/** The request was sent and its answer is awaited: a small sign, which gives way to a request that needs the user. */
const isVoiceQuiet = (voice: IslandVoiceState) => voice.phase === 'waiting' && !!voice.quiet;
const VOICE_PILL_LABEL: Partial<Record<IslandVoiceState['phase'], string>> = { loading: 'Starting', listening: 'Listening', transcribing: 'Transcribing', confirm: 'Confirm', sending: 'Sending', waiting: 'Sent', speaking: 'Speaking', error: 'Voice error' };
const VOICE_BARS = [0.55, 0.85, 1, 0.75, 0.5];
function VoiceBars({ level, small }: { level: number; small?: boolean }) {
  return <span className={'island-voice-bars' + (small ? ' island-voice-bars-small' : '')} aria-hidden="true">{VOICE_BARS.map((w, i) => <i key={i} style={{ '--l': Math.max(0.12, Math.min(1, level * w * 1.4 + 0.1)) } as CSSProperties}/>)}</span>;
}
function VoicePill({ voice }: { voice: IslandVoiceState }) {
  const label = voice.phase === 'waiting' && voice.target ? voice.target.title : VOICE_PILL_LABEL[voice.phase] ?? '';
  return <div className={'island-bubble island-bubble-selected island-pill island-pill-voice'} data-phase={voice.phase} style={{ '--x': '-110px', '--w': '220px' } as CSSProperties}><span className="island-bubble-face"><span className="island-ear">
    {voice.phase === 'error' ? <IconAlertTriangle size={16} className="island-voice-warn"/> : voice.phase === 'loading' || voice.phase === 'transcribing' || voice.phase === 'sending' ? <IconLoader2 className="island-spinner" size={16}/> : <IconMicrophone size={16} className="island-voice-mic"/>}
    <strong>{label}</strong></span><span className="island-ear island-ear-end">
    {voice.phase === 'listening' && <VoiceBars level={voice.level} small/>}
    {(voice.phase === 'waiting') && <span className="island-typing" aria-hidden="true"><i/><i/><i/></span>}
    {voice.phase === 'speaking' && <span className="island-pill-playing" aria-hidden="true"><i/><i/><i/></span>}
  </span></span></div>;
}
function VoiceCard({ voice, dispatch }: { voice: IslandVoiceState; dispatch: (op: IslandVoiceOp, text?: string) => void }) {
  const [text, setText] = useState(voice.transcript);
  const [now, setNow] = useState(() => Date.now());
  const confirming = voice.phase === 'confirm';
  useEffect(() => { if (confirming) setText(voice.transcript); }, [confirming]);
  const until = confirming ? voice.confirmUntil : null;
  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [until]);
  const remainingMs = until ? Math.max(0, until - now) : 0;
  const totalRef = useRef({ until: 0, ms: 1 });
  if (until && totalRef.current.until !== until) totalRef.current = { until, ms: Math.max(1, until - Date.now()) };
  const submit = () => { if (text.trim()) dispatch('send', text.trim()); };
  const target = voice.target?.title;
  const heading: [string, string] = voice.phase === 'loading' ? ['Getting ready', 'One moment…']
    : voice.phase === 'listening' ? ['Listening…', voice.wakePhrase ? 'Say your request' : 'Say your request']
    : voice.phase === 'transcribing' ? ['Transcribing', 'One moment…']
    : voice.phase === 'confirm' ? [until ? `Sending in ${Math.ceil(remainingMs / 1000)}s` : 'Edit, then send', 'Is this right?']
    : voice.phase === 'sending' || voice.phase === 'waiting' ? [target ? `Sent to ${target}` : 'Sent', voice.phase === 'waiting' ? 'Waiting for the reply' : 'Sending…']
    : voice.phase === 'speaking' ? [target ?? 'Reply', 'Speaking']
    : [voice.error ?? 'Something went wrong', 'Voice'];
  const closeLabel = voice.phase === 'error' ? 'Dismiss error' : voice.phase === 'confirm' ? 'Cancel request' : 'Cancel';
  return <>
    <div className="island-card-header">
      <span className={'island-badge island-voice-badge' + (voice.phase === 'listening' ? ' island-voice-live' : '') + (voice.phase === 'error' ? ' island-voice-error' : '')}>
        {voice.phase === 'error' ? <IconAlertTriangle size={20}/> : voice.phase === 'loading' || voice.phase === 'transcribing' || voice.phase === 'sending' ? <IconLoader2 className="island-spinner" size={20}/> : <IconMicrophone size={20}/>}
      </span>
      <div className="island-heading"><span>{heading[1]}</span><strong>{heading[0]}</strong></div>
      {voice.phase === 'listening' && <VoiceBars level={voice.level}/>}
      {confirming && until && <svg className="island-voice-ring" viewBox="0 0 28 28" aria-hidden="true"><circle className="island-voice-ring-track" cx="14" cy="14" r="11"/><circle key={until} className="island-voice-ring-arc" cx="14" cy="14" r="11" style={{ animationDuration: `${totalRef.current.ms}ms` }}/></svg>}
      <div className="island-header-actions">
        {voice.phase === 'speaking' && <button type="button" className="island-circle" aria-label="Stop speaking" onClick={() => dispatch('stop-speaking')}><IconPlayerStopFilled size={16}/></button>}
        {voice.phase !== 'speaking' && <button type="button" className="island-circle" aria-label={closeLabel} onClick={() => dispatch('cancel')}><IconX size={18}/></button>}
      </div>
    </div>
    {confirming && <form className="island-reply island-voice-edit" onSubmit={e => { e.preventDefault(); submit(); }}>
      <input type="text" value={text} aria-label="Your request" placeholder="Your request" autoComplete="off" spellCheck onChange={e => { setText(e.target.value); dispatch('edit', e.target.value); }} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); submit(); } }}/>
      <button type="submit" className="primary island-voice-send" disabled={!text.trim()}><IconSend2 size={15}/> Send</button>
    </form>}
    {(voice.phase === 'sending' || voice.phase === 'waiting') && <div className="island-voice-body"><p className="island-voice-text">{voice.transcript}</p>{voice.phase === 'waiting' && <span className="island-typing" aria-hidden="true"><i/><i/><i/></span>}</div>}
    {voice.phase === 'speaking' && voice.reply && <p className="island-voice-text island-voice-reply">{voice.reply}</p>}
    {voice.phase === 'listening' && <p className="island-voice-hint">{voice.wakePhrase && !voice.manual ? `Heard “${voice.wakePhrase}”. ` : ''}Stop talking to finish.</p>}
  </>;
}
function Avatar({ src, name, small }: { src: string | null; name: string; small?: boolean }) {
  const safe = safeAvatar(src);
  return <span className={'island-avatar' + (small ? ' island-avatar-small' : '')} aria-hidden="true">{safe ? <img src={safe} alt="" draggable={false}/> : initials(name)}</span>;
}
/** A message from a plugin: who wrote, where, a preview, and the plugin's own actions. An action with `input` is an inline reply. */
function MessageCard({ notification, disabled, busy, draft, setDraft, send: dispatch, act, audio, sendAudio }: { notification: AppNotification; disabled: boolean; busy: boolean; draft: string; setDraft: (text: string) => void; send: (action: 'dismiss' | 'open' | 'hold') => void; act: (actionId: string, input?: string) => void; audio: IslandAudioState | null; sendAudio: (op: IslandAudioOp, value?: number) => Promise<unknown> }) {
  const plugin = notification.plugin!;
  const reply = plugin.actions.find(a => a.input);
  const others = plugin.actions.filter(a => a !== reply);
  const text = draft.trim();
  const submit = () => { if (reply && text && !disabled) act(reply.id, text); };
  // A photo, sticker or video shows as its thumbnail (the island only gets one when it is ready); the caption goes under it and replaces the "Photo" text.
  const media = plugin.media?.thumb ? safeMedia(plugin.media) : null;
  return <div className="island-notification island-message" data-kind="message">
    <div className="island-card-header">
      <Avatar src={plugin.avatar} name={notification.title}/>
      <button type="button" className="island-notification-main" disabled={!plugin.target} onClick={() => dispatch('open')} aria-label={`${plugin.name}: message from ${notification.title}${plugin.target ? '. Open chat in Floq' : ''}`}>
        <span className="island-notification-kind">{plugin.name}{plugin.subtitle ? ` · ${plugin.subtitle}` : ''}</span>
        <strong className="island-notification-title">{notification.title}</strong>
        {notification.body && !media && <span className="island-notification-body">{notification.body}</span>}
      </button>
      <div className="island-header-actions"><button type="button" className="island-circle" aria-label="Dismiss notification" onClick={() => dispatch('dismiss')}><IconX size={18}/></button></div>
    </div>
    {media && <div className={'island-media island-media-' + media.kind}>
      <button type="button" className="island-media-thumb" disabled={!plugin.target} onClick={() => dispatch('open')} aria-label={`${media.kind === 'image' ? 'Photo' : media.kind === 'video' ? 'Video' : 'Sticker'} from ${notification.title}${plugin.target ? '. Open chat in Floq' : ''}`} style={{ width: media.width, aspectRatio: `${media.width} / ${media.height}` } as CSSProperties}>
        <img src={media.thumb} width={media.width} height={media.height} alt="" draggable={false}/>
        {media.kind === 'video' && <span className="island-media-play" aria-hidden="true"><IconPlayerPlayFilled size={18}/></span>}
      </button>
      {media.caption && <span className="island-notification-body island-media-caption">{media.caption}</span>}
    </div>}
    {plugin.audio && <IslandAudio id={notification.id} label={notification.body && notification.body.length <= 40 ? notification.body : 'Audio'} meta={plugin.audio} state={audio} send={sendAudio}/>}
    {reply && <form className="island-reply" onSubmit={e => { e.preventDefault(); submit(); }}>
      <input type="text" value={draft} maxLength={MAX_REPLY_CHARS} disabled={disabled} placeholder={reply.input?.placeholder || reply.label} aria-label={`${reply.label} to ${notification.title}`} autoComplete="off" spellCheck onFocus={() => dispatch('hold')} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); submit(); } }}/>
      <button type="submit" className="primary island-circle" disabled={disabled || !text} aria-label={`Send ${reply.label.toLowerCase()}`}>{busy ? <IconLoader2 className="island-spinner" size={16}/> : <IconSend2 size={16}/>}</button>
    </form>}
    {(others.length > 0 || plugin.target) && <div className="island-actions island-message-actions">
      {others.map(a => <button key={a.id} type="button" disabled={disabled} onClick={() => act(a.id)}>{a.label}</button>)}
      {plugin.target && <button type="button" onClick={() => dispatch('open')}>Open chat</button>}
    </div>}
  </div>;
}
/** Session of the agent that asked, when the request names one: its face goes on the pill. */
const askedBy = (item: AttentionItem | undefined): string | undefined => item?.kind === 'approval' ? (item.approval.requester?.kind === 'plugin' ? undefined : item.approval.requester?.id) : item?.kind === 'decision' ? item.decision.sessionId : undefined;
export default function IslandRoot({ initialSnapshot = null, initialExpanded = false, initialOutcome = null }: { initialSnapshot?: IslandSnapshot | null; initialExpanded?: boolean; initialOutcome?: Outcome | null } = {}) {
  const [snapshot, setSnapshot] = useState<IslandSnapshot | null>(initialSnapshot);
  const [displaySnapshot, setDisplaySnapshot] = useState<IslandSnapshot | null>(initialSnapshot?.items.length ? initialSnapshot : null);
  const [motion, setMotion] = useState<'enter' | 'exit' | 'pulse-a' | 'pulse-b' | 'idle'>(initialSnapshot?.items.length ? 'enter' : 'idle');
  const displayed = useRef(initialSnapshot?.items.length ? initialSnapshot : null);
  const motionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pulse = useRef(false);
  const [expanded, setExpanded] = useState(initialExpanded);
  const [selectedGroup, setSelectedGroup] = useState<AttentionGroup>('agent');
  const [pinned, setPinned] = useState(false);
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Hover opens after a short beat (the pill swells meanwhile). The DOM and the native cursor watcher both report a hover: the first one counts. */
  const openSoon = () => { openTimer.current ??= setTimeout(() => { openTimer.current = undefined; setExpanded(true); }, ISLAND_HOVER_OPEN_MS); };
  const cancelOpen = () => { clearTimeout(openTimer.current); openTimer.current = undefined; };
  /** True while the pointer is really over the DOM island: a native "collapse" must not close it under the cursor. */
  const hovered = useRef(false);
  const [selected, setSelected] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, DecisionAnswer[]>>({});
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [localError, setLocalError] = useState<string>();
  const [, rerender] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const submitting = useRef<string | null>(null);
  const sawBusy = useRef(false);
  const [submission, setSubmission] = useState<'busy' | 'success' | null>(null);
  const previous = useRef<IslandSnapshot | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(initialOutcome);
  const [leaving, setLeaving] = useState(false);
  const outcomeRef = useRef<Outcome | null>(initialOutcome);
  outcomeRef.current = outcome;
  const pendingOutcome = useRef<Outcome | null>(null);
  /** Requests answered in this window: never counted or shown again, even while the main window still replays them (empty-queue deferral). */
  const answeredIds = useRef(new Set<string>());
  const oldEpochs = useRef(new Set<string>());
  useEffect(() => {
    if (displayed.current?.items.length) motionTimer.current = setTimeout(() => setMotion('idle'), 420);
    let disposed = false; let retry: ReturnType<typeof setInterval> | undefined; const unlisteners: (() => void)[] = [];
    const onError = (e: ErrorEvent) => islandLog('window error: ' + String(e.message).slice(0, 200));
    const onRejection = (e: PromiseRejectionEvent) => islandLog('unhandled rejection: ' + String(e.reason).slice(0, 200));
    // Re-sync when the window comes back (focus, visible): the main window republishes its latest snapshot on 'ready'.
    const resync = () => { if (document.visibilityState === 'visible') void send({type:'ready'}).catch(() => undefined); };
    const onVisibility = () => { islandLog('visibility ' + document.visibilityState); resync(); };
    window.addEventListener('focus', resync);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    document.addEventListener('visibilitychange', onVisibility);
    void (async () => {
      try {
        const snapshotListener = await listen<IslandSnapshot>('island:snapshot', ({payload}) => {
          if (oldEpochs.current.has(payload.epoch) || !acceptSnapshot(previous.current, payload)) return;
          if (previous.current && previous.current.epoch !== payload.epoch) oldEpochs.current.add(previous.current.epoch);
          previous.current = payload; setSnapshot(payload);
          const old = displayed.current;
          if (payload.items.length) {
            clearTimeout(motionTimer.current);
            displayed.current = payload; setDisplaySnapshot(payload);
            if (!old || old.items.length === 0) {
              setMotion('enter');
              motionTimer.current = setTimeout(() => setMotion('idle'), 420);
            } else if (payload.items.some(item => !old.items.some(existing => existing.id === item.id))) {
              pulse.current = !pulse.current;
              setMotion(pulse.current ? 'pulse-a' : 'pulse-b');
              motionTimer.current = setTimeout(() => setMotion('idle'), 420);
            } else {
              setMotion(currentMotion => currentMotion === 'exit' ? 'enter' : currentMotion);
              motionTimer.current = setTimeout(() => setMotion('idle'), 420);
            }
          } else if (old?.items.length) {
            clearTimeout(motionTimer.current);
            // Mark the presentation as exiting while retaining its last contents.
            displayed.current = { ...old, items: [] };
            setMotion('exit');
            motionTimer.current = setTimeout(() => { displayed.current = null; setDisplaySnapshot(null); setMotion('idle'); }, 260);
          }
        });
        if (disposed) { snapshotListener(); return; } unlisteners.push(snapshotListener);
        const hoverListener = await listen<{expanded:boolean}>('island:hover', ({payload}) => {
          if (payload.expanded) { clearTimeout(leaveTimer.current); openSoon(); return; }
          if (!hovered.current) cancelOpen();
          if (!outcomeRef.current && !hovered.current && !pinnedRef.current) setExpanded(false);
        });
        if (disposed) { hoverListener(); return; } unlisteners.push(hoverListener);
        await send({type:'ready'});
        retry = setInterval(() => { if (!previous.current) void send({type:'ready'}).catch(() => undefined); }, 1000);
      } catch (e) { if (!disposed) setLocalError(String(e)); }
    })();
    return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onRejection); document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('focus', resync); disposed = true; clearInterval(retry); unlisteners.forEach(fn => fn()); clearTimeout(motionTimer.current); };
  }, []);
  const allItems = (displaySnapshot?.items ?? []).filter(i => !answeredIds.current.has(i.id));
  const groups = groupAttentionItems(allItems);
  /** The card drawn last. */
  const held = useRef<AttentionItem | null>(null);
  const [endedSeen, setEndedSeen] = useState<string | null>(null);
  const activeGroup = chooseGroup(groups, selectedGroup, expanded, held.current?.id);
  const items = groups[activeGroup];
  const present = { messages: groups.messages.length > 0, agent: groups.agent.length > 0 };
  const geo = pillGeometry(present, activeGroup);
  // A pill that just lost its last item stays on screen while it closes up with the other one (ISLAND_BUBBLE_MS), laid out as a lone pill.
  const [gone, setGone] = useState({ messages: false, agent: false });
  const lastGroups = useRef<{ messages: AttentionItem[]; agent: AttentionItem[] }>({ messages: [], agent: [] });
  if (groups.messages.length) lastGroups.current.messages = groups.messages;
  if (groups.agent.length) lastGroups.current.agent = groups.agent;
  const prevPresent = useRef(present);
  const goneTimers = useRef<Partial<Record<AttentionGroup, ReturnType<typeof setTimeout>>>>({});
  useLayoutEffect(() => {
    const before = prevPresent.current; prevPresent.current = present;
    for (const g of ['messages', 'agent'] as const) {
      clearTimeout(goneTimers.current[g]);
      if (present[g]) setGone(old => (old[g] ? { ...old, [g]: false } : old));
      else if (before[g]) { setGone(old => ({ ...old, [g]: true })); goneTimers.current[g] = setTimeout(() => setGone(old => ({ ...old, [g]: false })), ISLAND_BUBBLE_MS); }
    }
  }, [present.messages, present.agent]);
  useEffect(() => () => { clearTimeout(goneTimers.current.messages); clearTimeout(goneTimers.current.agent); clearTimeout(snapTimer.current); cancelOpen(); }, []);
  /** True for one beat while the shell re-aims at the other pill (no slide between pills). */
  const [snap, setSnap] = useState(false);
  const snapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastCurrent = useRef<AttentionItem | undefined>(undefined);
  const replayed = !!displaySnapshot?.gone || (!!snapshot && !snapshot.items.length);
  const card = chooseCard({ items, picked: selected, held: held.current, open: expanded, gone: replayed, answered: answeredIds.current, endedSeen });
  if (card && !submission) lastCurrent.current = card.item;
  const current = submission && lastCurrent.current ? lastCurrent.current : card?.item;
  /** It was answered on another device or in the main window, expired, or was withdrawn: say so, with nothing left to press. */
  const ended = !submission && !!card?.ended;
  const currentId = current?.id;
  useLayoutEffect(() => {
    held.current = current ?? null;
    // Once read, the card is the user's choice: a later one never takes its place.
    if (expanded && currentId && !ended && selected !== currentId) setSelected(currentId);
  });
  useEffect(() => {
    if (!ended || !currentId) return;
    const timer = setTimeout(() => setEndedSeen(currentId), ENDED_CARD_MS);
    return () => clearTimeout(timer);
  }, [ended, currentId]);
  const answers = current ? drafts[current.id] ?? [] : [];
  useEffect(() => { setLocalError(undefined); }, [current?.id]);
  // The "next card" reveal plays only when the displayed card changes while the island is open, never on every expand.
  const [cardEnter, setCardEnter] = useState(false);
  /** -1 when the card on screen was reached with "Previous": it then comes in from the left. */
  const cardDirection = useRef(1);
  const shownCard = useRef<string | undefined>(undefined);
  // Voice takes the card while it is active: the island opens expanded and stays pinned (no hover collapse) until the phase returns to off/idle.
  const voice = isVoiceShown(snapshot?.voice) && !(isVoiceQuiet(snapshot!.voice!) && snapshot!.items.length > 0) ? snapshot!.voice! : null;
  const voiceOpen = !!voice && !isVoiceQuiet(voice);
  const shellLayout = useIslandLayout({
    active: (!!snapshot?.items.length && (!!displaySnapshot || !!outcome)) || !!voice,
    expanded: voice ? voiceOpen : expanded,
    pinned: pinned || voiceOpen || !!submission || (!!current && !!snapshot?.busy.includes(current.id)),
    requestKey: voice ? 'voice' : outcome ? `result:${outcome.id}` : ended ? `ended:${currentId}` : currentId,
    content,
    collapsedWidth: geo.windowWidth,
  });
  // A click or key already on its way to the card before must not answer this one.
  const [guard] = useState(() => createAnswerGuard());
  useLayoutEffect(() => { guard.show(expanded && !voice && !outcome && !ended && currentId ? currentId : null); }, [guard, expanded, voice, outcome, ended, currentId]);
  useLayoutEffect(() => {
    const changed = shownCard.current !== undefined && current?.id !== undefined && shownCard.current !== current.id;
    shownCard.current = current?.id ?? shownCard.current;
    if (changed && shellLayout.expanded) setCardEnter(true);
    else cardDirection.current = 1;
  }, [current?.id]);
  useLayoutEffect(() => { if (!shellLayout.expanded) setCardEnter(false); }, [shellLayout.expanded]);
  useEffect(() => {
    const id = submitting.current;
    if (!id || !snapshot) return;
    if (snapshot.busy.includes(id)) { sawBusy.current = true; return; }
    if (snapshot.error) { submitting.current = null; sawBusy.current = false; pendingOutcome.current = null; setSubmission(null); return; }
    if (!sawBusy.current && (snapshot.gone || !snapshot.items.some(item => item.id === id))) {
      // It ended before the main window took the answer: that is not our result to report. The card says that it ended.
      submitting.current = null; pendingOutcome.current = null; setSubmission(null);
      return;
    }
    if (sawBusy.current) {
      submitting.current = null; sawBusy.current = false;
      const completed = pendingOutcome.current;
      pendingOutcome.current = null;
      if (completed?.id === id) {
        // The API acknowledgement, not the native dispatch promise, completes this request.
        answeredIds.current.add(id);
        setDrafts(old => { const next = { ...old }; delete next[id]; return next; });
        setReplies(old => { const next = { ...old }; delete next[id]; return next; });
        const remaining = (displayed.current?.items ?? []).filter(item => !answeredIds.current.has(item.id));
        clearTimeout(leaveTimer.current);
        setLeaving(false); setExpanded(true);
        if (remaining.length) {
          const index = Math.max(0, items.findIndex(item => item.id === id));
          setSelected(remaining[index % remaining.length].id);
          setOutcome(null); setSubmission(null);
        } else {
          setOutcome(completed); setSubmission('success');
        }
      } else {
        // Opening a native terminal keeps its existing short completion behaviour.
        setSubmission('success');
      }
    }
  }, [snapshot]);
  // New work takes priority over a final confirmation that is still fading out.
  useEffect(() => {
    if (!outcome || submission !== 'success' || !items.length) return;
    clearTimeout(leaveTimer.current);
    setOutcome(null); setLeaving(false); setSubmission(null); setExpanded(true);
    setSelected(items[0].id);
  }, [items.length, outcome, submission]);
  useEffect(() => {
    if (submission !== 'success') return;
    const finish = () => {
      setSubmission(null); setPinned(false); setExpanded(false); setOutcome(null); setLeaving(false);
      // Nothing else is waiting: the result already faded out, so drop the island without replaying the slide-out over it.
      if (outcome && !displayed.current?.items.some(item => !answeredIds.current.has(item.id))) {
        clearTimeout(motionTimer.current); displayed.current = null; setDisplaySnapshot(null); setMotion('idle');
      } else if (outcome) { clearTimeout(motionTimer.current); setMotion('enter'); motionTimer.current = setTimeout(() => setMotion('idle'), 420); }
    };
    let fade: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      if (!outcome) { finish(); return; }
      setLeaving(true); fade = setTimeout(finish, OUTCOME_FADE_MS);
    }, outcome ? OUTCOME_HOLD_MS : 700);
    return () => { clearTimeout(timer); clearTimeout(fade); };
  }, [submission]);
  const disabled = !snapshot?.connected || !!submission || (!!current && snapshot.busy.includes(current.id));
  const cycleDisabled = !!submission || (!!current && !!snapshot?.busy.includes(current.id));
  const act = (intent: IslandIntent) => {
    if (intent.type === 'ready' || intent.type === 'voice' || submitting.current || disabled || ended || !guard.take(intent.id)) return;
    guard.release(intent.id); // one answer at a time is already ensured by `submitting`, which also ends when the answer fails
    setLocalError(undefined); submitting.current = intent.id; sawBusy.current = false; setSubmission('busy');
    const item = items.find(i => i.id === intent.id);
    pendingOutcome.current = intent.type === 'approval'
      ? { id: intent.id, kind: intent.decision === 'allow' ? 'accepted' : 'refused', title: item?.kind === 'approval' ? item.approval.action : '' }
      : intent.type === 'decision'
        ? { id: intent.id, kind: 'sent', title: item?.kind === 'decision' ? item.decision.questions[0]?.header || item.decision.sessionName : '' }
        : intent.type === 'notification-action'
          ? { id: intent.id, kind: intent.input !== undefined ? 'sent' : 'accepted', title: item?.kind === 'notification' ? (intent.input !== undefined ? `To ${item.notification.title}` : item.notification.title) : '', label: intent.input !== undefined ? undefined : 'Done' }
          : null;
    void send(intent).catch(e => { submitting.current = null; pendingOutcome.current = null; setSubmission(null); setLocalError(String(e)); });
  };
  const actNotification = (id: string, action: 'dismiss' | 'open' | 'hold') => {
    if (action === 'hold') { void send({ type: 'notification', id, action }).catch(() => undefined); return; }
    answeredIds.current.add(id); rerender(n => n + 1);
    void send({ type: 'notification', id, action }).catch(e => { answeredIds.current.delete(id); rerender(n => n + 1); setLocalError(String(e)); });
  };
  const cycle = (delta: number) => { if (submitting.current || cycleDisabled || !items.length) return; cardDirection.current = delta; const index = items.findIndex(i => i.id === current?.id); setSelected(items[(index + delta + items.length) % items.length]?.id); };
  const answer = (questionId: string, optionIds: string[], text: string) => {
    if (!current || disabled) return;
    const id = current.id;
    setDrafts(old => ({ ...old, [id]: [...(old[id] ?? []).filter(a => a.questionId !== questionId), { questionId, optionIds, text }] }));
  };
  if ((!displaySnapshot || (!items.length && !current)) && !outcome && !voice) { hovered.current = false; return null; }
  // While the result is shown, queue motion (an exit from the emptied queue, or an enter from a new request) must not replay over it.
  const playing = (id: string) => snapshot?.audio?.status === 'playing' && snapshot.audio.id === id;
  const faceOf = (group: AttentionGroup, groupItems: AttentionItem[]) => {
    const latest = groupItems[0];
    if (latest?.kind === 'notification' && (group === 'messages' || groupItems.every(i => i.kind === 'notification'))) {
      const n = latest.notification; const { Icon } = levelMeta[n.level];
      return <><span className="island-ear">{n.plugin ? <Avatar small src={n.plugin.avatar} name={n.title}/> : <Icon className="island-pill-level" data-level={n.level} size={16}/>}<strong className="island-pill-title">{n.title}</strong></span><span className="island-ear island-ear-end">{playing(n.id) && <span className="island-pill-playing" role="img" aria-label="Playing"><i/><i/><i/></span>}{groupItems.length > 1 && <span className="island-pill-more">+{groupItems.length - 1}</span>}</span></>;
    }
    const face = askedBy(groupItems.find(item => askedBy(item)));
    return <><span className="island-ear">{face ? <span className="island-face" aria-hidden="true" dangerouslySetInnerHTML={{ __html: robotAvatarSvg(face, false) }}/> : <i className="island-dot"/>}<strong><span key={groupItems.length} className="island-count">{groupItems.length}</span> waiting</strong></span><span className="island-ear island-ear-end island-typing" aria-hidden="true"><i/><i/><i/></span></>;
  };
  /** Hovering or clicking a pill opens that group; the shell re-aims at the pill first (one beat, no transition) so it grows out of the pill under the pointer. */
  const choose = (group: AttentionGroup, by: 'hover' | 'click') => {
    clearTimeout(leaveTimer.current); cancelOpen();
    const idle = !shellLayout.expanded && shellLayout.phase === 'collapsed';
    if (group !== activeGroup && present[group] && idle) {
      setSelectedGroup(group); setSnap(true); clearTimeout(snapTimer.current);
      snapTimer.current = setTimeout(() => { setSnap(false); if (by === 'click' || hovered.current) setExpanded(true); }, by === 'click' ? 40 : ISLAND_HOVER_OPEN_MS);
    } else if (by === 'click') setExpanded(true);
    else openSoon();
  };
  const bubble = (group: AttentionGroup) => {
    const shown = present[group];
    if (!shown && !gone[group]) return null;
    const rect = shown ? geo.pills[group]! : leavingPillRect();
    const groupItems = shown ? groups[group] : lastGroups.current[group];
    const label = group === 'messages' ? `${groupItems.length} message${groupItems.length === 1 ? '' : 's'}` : `${groupItems.length} agent item${groupItems.length === 1 ? '' : 's'} waiting`;
    return <button key={group} type="button" data-group={group} tabIndex={shown ? 0 : -1} aria-label={label} className={'island-bubble island-' + (group === 'messages' ? 'message' : 'agent') + '-bubble' + (shown && group === activeGroup ? ' island-bubble-selected' : '') + (shown ? '' : ' island-bubble-gone')} style={{ '--x': `${rect.x}px`, '--w': `${rect.w}px` } as CSSProperties} onClick={() => choose(group, 'click')}><span className="island-bubble-face">{faceOf(group, groupItems)}</span></button>;
  };
  const shownMotion = outcome || voice ? 'idle' : motion;
  return <div className={'island island-' + shownMotion + ' ' + (shellLayout.expanded ? 'expanded' : 'collapsed') + ' island-phase-' + shellLayout.phase + (snap ? ' island-snap' : '') + (present.messages && present.agent ? ' island-split' : '') + (outcome ? ' island-outcome island-outcome-' + outcome.kind + (leaving ? ' island-leaving' : '') : '')} ref={body} style={{ height: shellLayout.height, '--island-width': `${shellLayout.width}px`, '--il': `${geo.insetLeft}px`, '--ir': `${geo.insetRight}px`, '--island-content-max-height': `${shellLayout.contentMaxHeight}px` } as CSSProperties} onMouseOver={e => { const first = !hovered.current; if (first) islandLog('dom enter'); hovered.current = true; clearTimeout(leaveTimer.current); const group = (e.target as Element).closest?.('[data-group]')?.getAttribute('data-group') as AttentionGroup | null | undefined; if (group && group !== activeGroup && present[group]) choose(group, 'hover'); else if (first) openSoon(); }} onMouseLeave={() => { islandLog('dom leave'); hovered.current = false; cancelOpen(); clearTimeout(leaveTimer.current); leaveTimer.current = setTimeout(() => { if (!pinnedRef.current && !outcomeRef.current) setExpanded(false); }, ISLAND_LEAVE_GRACE_MS); }} onKeyDown={e => { if (e.key === 'Escape') { setPinned(false); setExpanded(false); } if (current?.kind === 'decision' && e.key === 'Enter' && e.ctrlKey && !e.repeat && !disabled && current.decision.answerMode !== 'terminal' && validAnswers(current.decision.questions, answers)) { e.preventDefault(); act({type:'decision', id:current.id, answers}); } }} onFocusCapture={e => { if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) setPinned(true); }} onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) setPinned(false); }}>
    <div className="island-shell">
    {voice ? <div className="island-content island-voice" data-phase={voice.phase} ref={content} role="status" aria-live="polite" aria-hidden={!shellLayout.expanded} inert={!shellLayout.expanded}>
      <VoiceCard voice={voice} dispatch={(op, text) => { void send({ type: 'voice', op, ...(text !== undefined ? { text } : {}) }).catch(e => setLocalError(String(e))); }}/>
      {localError && <p role="alert" className="island-error">{localError}</p>}
    </div> : outcome ? <div className="island-content island-result" ref={content} role="status" aria-live="polite" aria-hidden={!shellLayout.expanded} inert={!shellLayout.expanded}>
      <span className="island-result-mark"><OutcomeMark kind={outcome.kind}/></span>
      <strong className="island-result-label">{outcome.label ?? OUTCOME_LABEL[outcome.kind]}</strong>
      {outcome.title && <span className="island-result-sub">{outcome.title}</span>}
    </div> : current && (current.kind === 'notification' ? <div key={current.id} className={'island-content' + (cardEnter ? ' island-card-enter' + (cardDirection.current < 0 ? ' island-card-back' : '') : '')} onAnimationEnd={e => { if (e.animationName === 'island-request-enter') { cardDirection.current = 1; setCardEnter(false); } }} ref={content} aria-hidden={!shellLayout.expanded} inert={!shellLayout.expanded}>
      {current.notification.plugin
        ? <MessageCard notification={current.notification} disabled={disabled} busy={submission === 'busy'} draft={replies[current.id] ?? ''} setDraft={text => setReplies(old => ({ ...old, [current.id]: text }))} send={action => actNotification(current.id, action)} act={(actionId, input) => act({ type: 'notification-action', id: current.id, actionId, ...(input !== undefined ? { input } : {}) })} audio={snapshot?.audio?.id === current.id ? snapshot.audio : null} sendAudio={(op, value) => send({ type: 'notification-audio', id: current.id, op, ...(value !== undefined ? { value } : {}) })}/>
        : <NotificationCard notification={current.notification} send={action => actNotification(current.id, action)}/>}
      {items.length > 1 && <div className="island-cycle"><button disabled={cycleDisabled} onClick={() => cycle(-1)} aria-label="Previous request"><IconChevronLeft size={15}/></button><div className="island-queue" aria-label={`Item ${items.indexOf(current)+1} of ${items.length}`}>{items.map(item => <span key={item.id} className={item.id === current.id ? 'active' : ''}/>)}</div><button disabled={cycleDisabled} onClick={() => cycle(1)} aria-label="Next request"><IconChevronRight size={15}/></button></div>}
      {(localError || (current.notification.plugin && snapshot?.error)) && <p role="alert" className="island-error">{localError || snapshot?.error}</p>}
    </div> : ended ? <div key={`ended:${current.id}`} className="island-content" ref={content} role="status" aria-live="polite" aria-hidden={!shellLayout.expanded} inert={!shellLayout.expanded}>
      <div className="island-card-header">
        <span className="island-badge">{current.kind === 'decision' ? <IconMessageQuestion size={20}/> : <IconShieldQuestion size={20}/>}</span>
        <div className="island-heading"><span>No longer waiting</span><strong className={current.kind === 'approval' ? 'island-title-command' : ''}>{current.kind === 'approval' ? current.approval.action : current.decision.questions[0]?.header || current.decision.questions[0]?.question || 'Agent question'}</strong></div>
      </div>
      <p className="island-meta">It was answered somewhere else, or it expired.</p>
    </div> : <div key={current.id} className={'island-content' + (cardEnter ? ' island-card-enter' + (cardDirection.current < 0 ? ' island-card-back' : '') : '')} onAnimationEnd={e => { if (e.animationName === 'island-request-enter') { cardDirection.current = 1; setCardEnter(false); } }} ref={content} aria-hidden={!shellLayout.expanded} inert={!shellLayout.expanded}>
      <div className="island-card-header">
        <span className="island-badge">{current.kind === 'decision' ? <IconMessageQuestion size={20}/> : <IconShieldQuestion size={20}/>} {current.kind === 'approval' && current.approval.irreversible && <i/>}</span>
        <div className="island-heading"><span>{current.kind === 'approval' ? `Needs your OK · ${actorLabel(current.approval.requester)}` : `Direction requested · ${current.decision.sessionName}`}</span><strong className={current.kind === 'approval' ? 'island-title-command' : ''}>{current.kind === 'approval' ? current.approval.action : current.decision.questions[0]?.header || current.decision.questions[0]?.question || 'Agent question'}</strong></div>
        {current.kind === 'approval' && <div className="island-header-actions"><button className="island-circle" aria-label="Decline" disabled={disabled} onClick={() => act({type:'approval', id:current.id, decision:'deny'})}><IconX size={18}/></button><button className="primary" disabled={disabled} onClick={() => act({type:'approval', id:current.id, decision:'allow'})}><IconCheck size={16}/> Accept</button></div>}
      </div>
      {current.kind === 'approval' ? <><div className="island-detail"><div><span className="island-risk">{RISK_LABEL[riskLevel(current.approval.action, current.approval.detail, current.approval.irreversible, current.approval.admin)]}</span>{current.approval.detail && <p>{current.approval.detail}</p>}<p className="island-meta">From {actorLabel(current.approval.requester)} · Target {actorLabel(current.approval.target)}</p></div></div></> : <DecisionCard decision={current.decision} answers={answers} answer={answer} disabled={disabled} act={act} submission={submission}/>}
      {items.length > 1 && <div className="island-cycle"><button disabled={cycleDisabled} onClick={() => cycle(-1)} aria-label="Previous request"><IconChevronLeft size={15}/></button><div className="island-queue" aria-label={`Request ${items.indexOf(current)+1} of ${items.length}`}>{items.map(item => <span key={item.id} className={item.id === current.id ? 'active' : ''}/>)}</div><button disabled={cycleDisabled} onClick={() => cycle(1)} aria-label="Next request"><IconChevronRight size={15}/></button></div>}
      {!snapshot?.connected && <p role="status">Disconnected. Reconnecting…</p>}{(snapshot?.error || localError) && <p role="alert" className="island-error">{snapshot?.error || localError}</p>}
    </div>)}
    </div>
    <div aria-hidden={shellLayout.expanded} inert={shellLayout.expanded} className="island-header island-pills">{voice ? <VoicePill voice={voice}/> : outcome ? <div className={'island-bubble island-bubble-selected island-pill island-pill-' + outcome.kind} style={{ '--x': '-110px', '--w': '220px' } as CSSProperties}><span className="island-bubble-face"><OutcomeMark kind={outcome.kind}/><strong>{outcome.label ?? OUTCOME_LABEL[outcome.kind]}</strong></span></div> : <>{bubble('messages')}{bubble('agent')}</>}</div>
  </div>;
}
function DecisionCard({decision, answers, answer, disabled, act, submission}: {decision: DecisionView; answers: DecisionAnswer[]; answer:(id:string, options:string[], text:string)=>void; disabled:boolean; act:(intent:IslandIntent)=>void; submission:'busy' | 'success' | null}) {
  return <>{decision.questions.map((q, index) => { const value = answers.find(a => a.questionId === q.id) ?? {questionId:q.id, optionIds:[], text:''}; return <div key={q.id}>{(q.header || index > 0) && <p>{q.header && index > 0 && <strong>{q.header}: </strong>}{q.question}</p>}{decision.answerMode !== 'terminal' && <><div className="island-options">{q.options.map(o => <label key={o.id}><input disabled={disabled} type={q.multiSelect ? 'checkbox' : 'radio'} name={q.id} checked={value.optionIds.includes(o.id)} onChange={e => answer(q.id, q.multiSelect ? e.target.checked ? [...value.optionIds,o.id] : value.optionIds.filter(id => id !== o.id) : [o.id], value.text)}/><span>{o.label}{o.description && <small>{o.description}</small>}</span></label>)}</div>{q.allowText && <label className="island-direction">Direction<textarea disabled={disabled} placeholder="Add direction…" value={value.text} onChange={e => answer(q.id,value.optionIds,e.target.value)} /></label>}</>}</div>; })}<div className="island-actions">{decision.source === 'native' && <button disabled={disabled} onClick={() => act({type:'terminal', id:decision.id})}>Open terminal</button>}{decision.answerMode !== 'terminal' && <button className="primary" disabled={disabled || !validAnswers(decision.questions, answers)} onClick={() => act({type:'decision', id:decision.id, answers})}>{submission === 'busy' ? <><IconLoader2 className="island-spinner" size={15}/> Sending</> : submission === 'success' ? <><IconCheck size={15}/> Sent</> : 'Send'}</button>}</div></>;
}

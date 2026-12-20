import test from 'node:test';
import assert from 'node:assert/strict';

const voice = await import('../src/lib/voice/engine-utils.ts');
const contract = await import('../src/lib/voice/contract.ts');

test('wake phrases are normalized and grammar always includes unknown speech', () => {
  assert.deepEqual(contract.wakePhrases({ name: '  Floq  ', prefixes: ['Olá', 'hey', ''] }), ['olá floq', 'hey floq', 'floq']);
  assert.deepEqual(voice.wakeGrammar(['olá floq']), ['olá floq', '[unk]']);
});

test('wake matching tolerates small recognition errors but rejects unrelated words', () => {
  assert.equal(voice.matchesWakePhrase('ola floc', ['olá floq']), true);
  assert.equal(voice.matchesWakePhrase('fala comigo', ['olá floq']), false);
});

test('speech summary strips markdown and code and keeps at most two sentences', () => {
  assert.equal(voice.summaryForSpeech('**Ready.** Here is the result. Third sentence. `secret()`'), 'Ready. Here is the result.');
});

test('voice settings merge defaults and sanitize nested target', () => {
  const settings = voice.mergeVoiceSettings({ name: 'Ada', target: { kind: 'session', id: 's1' }, prefixes: ['hey'] });
  assert.equal(settings.enabled, false);
  assert.deepEqual(settings.target, { kind: 'session', id: 's1' });
  assert.deepEqual(settings.prefixes, ['hey']);
  assert.equal(settings.pushToTalk, 'CommandOrControl+Shift+Space');
  assert.equal(voice.mergeVoiceSettings({ pushToTalk: null }).pushToTalk, null);
});

test('voice engine settings are sanitised and Supertonic is the default voice', () => {
  const defaults = voice.mergeVoiceSettings({});
  assert.equal(defaults.ttsEngine, 'supertonic');
  assert.equal(defaults.ttsStyle, 'F1');
  assert.equal(voice.mergeVoiceSettings({ ttsEngine: 'system', ttsStyle: 'M3' }).ttsEngine, 'system');
  assert.equal(voice.mergeVoiceSettings({ ttsEngine: 'x', ttsStyle: '../etc' }).ttsStyle, 'F1');
});

test('phase machine follows request flow and cancellation returns to idle', () => {
  assert.equal(voice.nextVoicePhase('idle', 'wake'), 'listening');
  assert.equal(voice.nextVoicePhase('listening', 'silence'), 'transcribing');
  assert.equal(voice.nextVoicePhase('transcribing', 'transcribed'), 'confirm');
  assert.equal(voice.nextVoicePhase('confirm', 'send'), 'sending');
  assert.equal(voice.nextVoicePhase('waiting', 'reply'), 'speaking');
  assert.equal(voice.nextVoicePhase('speaking', 'cancel'), 'idle');
});

test('voice instruction preserves transcript first and adds one plain-language line', () => {
  const transcript = 'Build the project, please.';
  const request = voice.voiceRequestText(transcript, 'en');
  assert.ok(request.startsWith(transcript + '  [voice request from the island]'));
  assert.equal(request.includes('\n'), false);
  assert.match(request, /floq notify --title "Voice reply" --category message --body/);
  assert.match(request, /1–2 short sentences.*no code.*English/);
});

test('voice reply matcher requires title, target session, and a notification after send', () => {
  const sentAt = Date.parse('2026-12-20T12:00:00Z');
  const notifications = [
    { id: 'old', title: 'Voice reply', sessionId: 's1', createdAt: '2026-12-20T11:59:59Z', body: 'old reply' },
    { id: 'other', title: 'Voice reply', sessionId: 's2', createdAt: '2026-12-20T12:00:01Z', body: 'wrong session' },
    { id: 'ok', title: 'Voice reply', sessionId: 's1', createdAt: '2026-12-20T12:00:02Z', body: 'Build passed.' },
  ];
  assert.equal(voice.matchVoiceReplyNotification(notifications, 's1', sentAt)?.id, 'ok');
});

test('wakeHit finds the phrase at the start and tells whether the request followed in the same breath', () => {
  const phrases = ['olá floq', 'hey floq'];
  assert.deepEqual(voice.wakeHit('olá floq', phrases), { hit: true, more: false });
  assert.deepEqual(voice.wakeHit('ola floq [unk] [unk]', phrases), { hit: true, more: true });
  assert.deepEqual(voice.wakeHit('[unk] hey floq', phrases), { hit: true, more: false });
  assert.deepEqual(voice.wakeHit('[unk] [unk] olá floq', phrases), { hit: false, more: false });
  assert.deepEqual(voice.wakeHit('[unk]', phrases), { hit: false, more: false });
  assert.deepEqual(voice.wakeHit('', phrases), { hit: false, more: false });
});

test('soundKey treats spellings of an invented name alike', () => {
  assert.equal(voice.soundKey('Floq'), voice.soundKey('Flock'));
  assert.equal(voice.soundKey('Floq'), voice.soundKey('flok'));
  assert.notEqual(voice.soundKey('Floq'), voice.soundKey('Flora'));
});

test('stripWakePhrase removes the wake words Whisper wrote, however it spelled the name', () => {
  assert.equal(voice.stripWakePhrase('Olá, Flock, abre o terminal do projeto.', 'Floq', 2), 'abre o terminal do projeto.');
  assert.equal(voice.stripWakePhrase('Hey Floq what is running', 'Floq', 2), 'what is running');
  assert.equal(voice.stripWakePhrase('Olá fogo, roda os testes', 'Floq', 2), 'roda os testes');
  assert.equal(voice.stripWakePhrase('Olá Floq.', 'Floq', 2), '');
});

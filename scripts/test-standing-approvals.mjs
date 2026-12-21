import test from 'node:test';
import assert from 'node:assert/strict';

const {
  STANDING_DANGER,
  MAX_STANDING_PATTERNS,
  MAX_STANDING_PATTERN_LEN,
  MAX_STANDING_USES,
  cleanPatternText,
  dangerTokens,
  findDangerousPatterns,
  parsePatternLines,
  defaultNextTenAmLocal,
  formatLocalDateTimeInput,
  parseLocalDateTimeInput,
  validateStandingApprovalDraft,
  sortStandingApprovals,
  formatUsesCount,
  formatUntilTime,
} = await import('../src/lib/standing-approvals.ts');

test('STANDING_DANGER includes every token from the spec', () => {
  for (const token of [
    'main', 'master', '--force', '--force-with-lease', '-f', '+',
    '--delete', '-d', '-D', ':',
    'delete', 'drop', 'truncate', 'reset', 'rm', 'destroy', 'wipe',
    'release', 'publish', 'production', 'prod', 'tag',
  ]) {
    assert.ok(STANDING_DANGER.includes(token), `missing ${token}`);
  }
});

test('dangerTokens detects word-boundary and git push flag/refspec dangers without false positives', () => {
  assert.deepEqual(dangerTokens('git push origin feature/*'), []);
  assert.deepEqual(dangerTokens('git push origin overnight-work'), []);
  assert.deepEqual(dangerTokens('npm run build'), []);
  assert.deepEqual(dangerTokens('gh pr create --base develop --head *'), []);
  // Substring words must not trigger word-boundary danger tokens:
  assert.deepEqual(dangerTokens('git push origin remain-branch'), []);
  assert.deepEqual(dangerTokens('deploy to staging-format'), []);

  assert.ok(dangerTokens('git push origin main').includes('main'));
  assert.ok(dangerTokens('git push origin master').includes('master'));
  assert.ok(dangerTokens('git push --force origin *').includes('--force'));
  assert.ok(dangerTokens('git push --force-with-lease origin *').includes('--force-with-lease'));
  assert.ok(dangerTokens('git push -f origin *').includes('-f'));
  assert.deepEqual(dangerTokens('curl -f https://example.com'), [], '-f only dangerous for git push');
  assert.ok(dangerTokens('git push origin +overnight').includes('+'));
  assert.ok(dangerTokens('git push origin +*').includes('+'));
  assert.ok(dangerTokens('git push origin :old-branch').includes(':'));
  assert.ok(dangerTokens('git push --delete origin *').includes('--delete'));
  assert.ok(dangerTokens('git push -d origin *').includes('-d'));
  assert.ok(dangerTokens('git push -D origin *').includes('-D'));
  assert.ok(dangerTokens('psql -c "DROP TABLE foo"').includes('drop'));
  assert.ok(dangerTokens('npm publish').includes('publish'));
  assert.ok(dangerTokens('deploy to prod').includes('prod'));
  assert.ok(dangerTokens('deploy production').includes('production'));
  assert.ok(dangerTokens('git tag v1.0.0').includes('tag'));
  assert.ok(dangerTokens('rm -rf dist').includes('rm'));
});

test('parsePatternLines cleans, validates bounds, and reports dangerous patterns', () => {
  const ok = parsePatternLines('  git push origin feature/* \n\n  gh pr create --title "Nightly"  ');
  assert.equal(ok.error, null);
  assert.deepEqual(ok.patterns, ['git push origin feature/*', "gh pr create --title 'Nightly'"]);
  assert.deepEqual(ok.dangerous, []);

  assert.ok(parsePatternLines('   \n  ').error);

  const many = Array.from({ length: MAX_STANDING_PATTERNS + 1 }, (_, i) => `git push origin b${i}`).join('\n');
  assert.ok(parsePatternLines(many).error);

  const tooLong = 'a'.repeat(MAX_STANDING_PATTERN_LEN + 1);
  assert.ok(parsePatternLines(tooLong).error);

  const risky = parsePatternLines('git push origin feature/*\ngit push --force origin main');
  assert.equal(risky.error, null);
  assert.equal(risky.dangerous.length, 1);
  assert.equal(risky.dangerous[0].pattern, 'git push --force origin main');
  assert.ok(risky.dangerous[0].tokens.includes('--force'));
  assert.ok(risky.dangerous[0].tokens.includes('main'));
  assert.equal(findDangerousPatterns(risky.patterns).length, 1);
  assert.equal(cleanPatternText('  hello\t"world"\u200b '), "hello 'world'");
});

test('defaultNextTenAmLocal picks today 10:00 before 10:00 and tomorrow 10:00 at or after 10:00', () => {
  const early = new Date(2026, 5, 10, 8, 30, 0, 0);
  const nextEarly = defaultNextTenAmLocal(early);
  assert.equal(nextEarly.getFullYear(), 2026);
  assert.equal(nextEarly.getMonth(), 5);
  assert.equal(nextEarly.getDate(), 10);
  assert.equal(nextEarly.getHours(), 10);
  assert.equal(nextEarly.getMinutes(), 0);

  const late = new Date(2026, 5, 10, 22, 15, 0, 0);
  const nextLate = defaultNextTenAmLocal(late);
  assert.equal(nextLate.getDate(), 11);
  assert.equal(nextLate.getHours(), 10);
  assert.equal(nextLate.getMinutes(), 0);

  const exact = new Date(2026, 5, 10, 10, 0, 0, 0);
  const nextExact = defaultNextTenAmLocal(exact);
  assert.ok(nextExact.getTime() > exact.getTime());
  assert.ok(nextExact.getTime() <= exact.getTime() + 24 * 60 * 60_000);
});

test('local datetime input formatting and parsing round-trip', () => {
  const date = new Date(2026, 11, 22, 10, 5, 0, 0);
  const str = formatLocalDateTimeInput(date);
  assert.equal(str, '2026-12-22T10:05');
  const parsed = parseLocalDateTimeInput(str);
  assert.ok(parsed);
  assert.equal(parsed.getTime(), date.getTime());
  assert.equal(parseLocalDateTimeInput('2026-02-31T10:00'), null);
  assert.equal(parseLocalDateTimeInput('not-a-date'), null);
});

test('validateStandingApprovalDraft validates all fields and enforces 24h ceiling', () => {
  const now = new Date(2026, 5, 10, 22, 0, 0, 0);
  const okUntil = formatLocalDateTimeInput(defaultNextTenAmLocal(now));

  const valid = validateStandingApprovalDraft({
    sessionId: 'sess-1',
    includeSubagents: true,
    patternsText: 'git push origin overnight/*',
    expiresAtLocal: okUntil,
    maxUsesText: '10',
    note: 'Overnight build',
  }, now);
  assert.deepEqual(valid.errors, {});
  assert.ok(valid.input);
  assert.equal(valid.input.sessionId, 'sess-1');
  assert.equal(valid.input.includeSubagents, true);
  assert.deepEqual(valid.input.patterns, ['git push origin overnight/*']);
  assert.equal(valid.input.maxUses, 10);
  assert.equal(valid.input.note, 'Overnight build');

  const past = validateStandingApprovalDraft({
    sessionId: 'sess-1',
    includeSubagents: false,
    patternsText: 'git push origin feat/*',
    expiresAtLocal: formatLocalDateTimeInput(new Date(now.getTime() - 60_000)),
    maxUsesText: '',
    note: '',
  }, now);
  assert.equal(past.input, null);
  assert.ok(past.errors.expiresAt);

  const tooFar = validateStandingApprovalDraft({
    sessionId: 'sess-1',
    includeSubagents: false,
    patternsText: 'git push origin feat/*',
    expiresAtLocal: formatLocalDateTimeInput(new Date(now.getTime() + 25 * 60 * 60_000)),
    maxUsesText: String(MAX_STANDING_USES + 1),
    note: 'x'.repeat(501),
  }, now);
  assert.equal(tooFar.input, null);
  assert.ok(tooFar.errors.expiresAt);
  assert.ok(tooFar.errors.maxUses);
  assert.ok(tooFar.errors.note);

  const missingAgent = validateStandingApprovalDraft({
    sessionId: '',
    includeSubagents: false,
    patternsText: '',
    expiresAtLocal: okUntil,
    maxUsesText: '0',
    note: '',
  }, now);
  assert.equal(missingAgent.input, null);
  assert.ok(missingAgent.errors.sessionId);
  assert.ok(missingAgent.errors.patterns);
  assert.ok(missingAgent.errors.maxUses);
});

test('sortStandingApprovals puts active grants first and orders newest first within groups', () => {
  const make = (id, status, createdAt) => ({
    id,
    session: { id: 's', name: 'Agent', projectId: null, projectName: null },
    includeSubagents: false,
    patterns: ['git push origin *'],
    dangerousPatterns: [],
    note: '',
    maxUses: null,
    uses: 0,
    createdAt,
    expiresAt: '2026-12-22T10:00:00.000Z',
    revokedAt: null,
    status,
    lastUsedAt: null,
  });
  const sorted = sortStandingApprovals([
    make('old-revoked', 'revoked', '2026-12-21T01:00:00.000Z'),
    make('older-active', 'active', '2026-12-21T02:00:00.000Z'),
    make('new-expired', 'expired', '2026-12-21T04:00:00.000Z'),
    make('newer-active', 'active', '2026-12-21T03:00:00.000Z'),
  ]);
  assert.deepEqual(sorted.map((x) => x.id), ['newer-active', 'older-active', 'new-expired', 'old-revoked']);
});

test('formatting helpers format uses and relative until times', () => {
  assert.equal(formatUsesCount(2, 10), '2/10');
  assert.equal(formatUsesCount(3, null), '3 / unlimited');
  const now = new Date(2026, 5, 10, 8, 0, 0, 0);
  assert.equal(formatUntilTime(new Date(2026, 5, 10, 10, 0, 0, 0), now), '10:00');
  assert.equal(formatUntilTime(new Date(2026, 5, 11, 10, 0, 0, 0), now), 'tomorrow 10:00');
});

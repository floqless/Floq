import { readFileSync } from "node:fs";
import { expect, test, type Page } from '@playwright/test';

// The app itself over a synthetic runtime: one project with a main agent and its helper.
const now = new Date().toISOString();
const agent = (id: string, title: string, parentSessionId: string | null) => ({ id, provider: 'claude', title, state: 'sleeping', cwd: '/w', projectCwd: '/w', projectId: 'p1', worktreeId: null, branch: 'main', cols: 80, rows: 24, createdAt: now, startedAt: now, endedAt: null, exitCode: null, signal: null, pid: null, seq: 0, bufferedBytes: 0, droppedBytes: 0, resumeCount: 0, sleepReason: null, activity: 'idle', role: null, parentSessionId });
const SESSIONS = [agent('s-helper', 'Helper', 's-main'), { ...agent('s-main', 'Main agent', null), botId: 'b-nova' }];
const PROJECT = { id: 'p1', name: 'Storefront', cwd: '/w', organizationId: 'org', createdAt: now, updatedAt: now, workspaces: [{ id: 'w1', projectId: 'p1', cwd: '/w', name: 'main', kind: 'main', branch: 'main', createdAt: now }] };
const ORG = { id: 'org', name: 'Studio', slug: 'studio', role: 'owner', createdAt: now };

async function open(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(([org, project, sessions]) => {
    localStorage.setItem('floq.connection', JSON.stringify({ baseUrl: 'http://synthetic-runtime.invalid', token: 't', user: { id: 'u1', email: 'a@example.invalid', name: 'Avery' } }));
    const key = 'floq.startup.v1:http://synthetic-runtime.invalid|u1|';
    localStorage.setItem(`${key}orgs`, JSON.stringify([org])); localStorage.setItem(`${key}projects:org`, JSON.stringify([project])); localStorage.setItem(`${key}sessions:org`, JSON.stringify(sessions));
  }, [ORG, PROJECT, SESSIONS] as const);
  await page.route('http://synthetic-runtime.invalid/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = path === '/v1/projects' ? { projects: [PROJECT] } : path === '/v1/sessions' ? { sessions: SESSIONS } : path === '/v1/organizations' ? { organizations: [ORG], activeOrganizationId: 'org' }
      : path.endsWith('/transcript') ? { state: 'none', status: 'idle', stamp: null, entries: [], cut: false } : path.endsWith('/messages') ? { provider: 'claude', messages: [] } : null;
    return body ? route.fulfill({ json: body, headers: { 'access-control-allow-origin': '*' } }) : route.abort();
  });
  await page.goto('/');
}

const GROUP = { id: 'g1', name: 'Storefront', projectId: 'p1', members: [
  { id: 'b-nova', name: 'Nova', botId: 'b-nova', sessionId: 's-main', provider: 'claude' }, { id: 'b-rex', name: 'Rex', botId: 'b-rex', sessionId: null, provider: 'codex' }, { id: 's-helper', name: 'Helper', botId: null, sessionId: 's-helper', provider: 'claude' }] };
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

async function openGroup(page: Page, theme = 'dark', extra: string[] = []) {
  const sent: string[] = [];
  const messages: Record<string, unknown>[] = [
    { id: 'm1', seq: 1, authorKind: 'user', authorId: null, body: '@Nova plan the checkout page, then get it built', mentions: ['s-main'], createdAt: at(9) },
    { id: 'm2', seq: 2, authorKind: 'agent', authorId: 's-main', body: 'Plan:\n\n1. A `CartSummary` with totals\n2. The address form\n3. Payment with Stripe\n\n@Rex please build step 1 and 2. Tests go in `checkout.spec.ts`.', mentions: ['b-rex'], createdAt: at(7) },
  ];
  extra.forEach((body, i) => messages.push({ id: 'extra' + i, seq: 3 + i, authorKind: 'user', authorId: null, body, mentions: [], createdAt: at(1) }));
  await page.addInitScript((theme) => localStorage.setItem('theme', theme), theme);
  await open(page);
  await page.route('http://synthetic-runtime.invalid/**', async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname, headers = { 'access-control-allow-origin': '*' };
    if (path === '/v1/info') return route.fulfill({ headers, json: { server: { name: 'floq-runtime', version: '9.9.9', providers: ['claude', 'codex'], capabilities: ['bots', 'project-group', 'session-provider-switch', 'session-model-switch'] },
      providers: [{ id: 'claude', available: true, models: [{ id: 'default', label: 'Default' }, { id: 'opus', label: 'Opus' }] }, { id: 'codex', available: true, models: [{ id: 'gpt', label: 'GPT' }] }] } });
    if (path === '/v1/inbox/agents/s-main/transcript') return route.fulfill({ headers, json: { state: 'ok', status: 'idle', stamp: '1', cut: false, entries: [
      { id: 'e1', at: at(8.9), type: 'user', text: '@Nova plan the checkout page', images: 0 },
      { id: 'e2', at: at(8.8), type: 'text', text: 'I look at the cart first.', images: 0 },
      { id: 'e3', at: at(8.7), type: 'tool', tool: { name: 'Bash', kind: 'command', status: 'done', target: null, title: null, command: 'npm test', output: 'ok', outputCut: false, files: [], plan: [], questions: [] } },
      { id: 'e4', at: at(8.6), type: 'tool', tool: { name: 'Read', kind: 'read', status: 'done', target: 'src/cart.ts', title: null, command: null, output: null, outputCut: false, files: [], plan: [], questions: [] } },
      { id: 'e5', at: at(7), type: 'text', text: messages[1].body, images: 0 }] } });
    if (path.startsWith('/v1/attachments/') && request.method() === 'GET') return route.fulfill({ headers,
      status: new URL(request.url()).searchParams.get('name') === 'missing.png' ? 404 : 200,
      contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
    });
    if (path === '/v1/projects/p1/group') return route.fulfill({ headers, json: { group: GROUP } });
    if (path === '/v1/bots') return route.fulfill({ headers, json: { bots: ['nova', 'rex'].map((n) => ({ id: `b-${n}`, name: n === 'nova' ? 'Nova' : 'Rex', job: '', instructions: '', avatarSeed: `face:${n}`, provider: n === 'nova' ? 'claude' : 'codex', model: null, effort: null, canRecruit: true, projectId: null, createdAt: now, updatedAt: now })) } });
    if (path === '/v1/channels/g1/messages' && request.method() === 'POST') {
      const body = request.postDataJSON().body as string; sent.push(body);
      const message = { id: `m${messages.length + 1}`, seq: messages.length + 1, authorKind: 'user', authorId: null, body, mentions: [], createdAt: at(0) }; messages.push(message);
      return route.fulfill({ status: 201, headers, json: { message } });
    }
    if (path === '/v1/channels/g1/messages') return route.fulfill({ headers, json: { messages, working: ['b-rex'] } });
    if (request.method() === 'OPTIONS') return route.fulfill({ headers: { ...headers, 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    return route.fallback();
  });
  await page.reload();
  await page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Group chat of Storefront' })).toBeVisible();
  return sent;
}

test('live Claude progress appears before the transcript flushes and is replaced once', async ({ page }) => {
  await openGroup(page);
  const headers = { 'access-control-allow-origin': '*' };
  const session = { ...SESSIONS[1], state: 'running', activity: 'working' };
  const text = '21 of 28 installed. Retrying the other seven.';
  let flushed = false;
  await page.routeWebSocket(/\/v1\/sessions\/s-main\/stream/, ws => {
    ws.send(JSON.stringify({ type: 'hello', session }));
    ws.send(JSON.stringify({ type: 'output', seq: 1, data: '\x1b[32m●\x1b[0m 21 of 28 installed. Retrying\r\n  the other seven.\r\n\r\n● Running a command…\r\n  $ do-not-render\r\n✻ Working… (5m 36s)\r\n❯ ' }));
  });
  await page.route('**/v1/sessions*', route => route.fulfill({ headers, json: { sessions: [session] } }));
  await page.route('**/v1/channels/g1/messages*', route => route.fulfill({ headers, json: { working: ['s-main'], messages: [
    { id: 'm1', seq: 1, authorKind: 'user', body: '@Nova install', mentions: ['s-main'], createdAt: at(5) },
  ] } }));
  await page.route('**/v1/inbox/agents/s-main/transcript*', route => route.fulfill({ headers, json: {
    state: 'ok', status: 'working', stamp: String(flushed), cut: false, entries: [
      { id: 'q1', at: at(4), type: 'user', text: 'install', images: 0 },
      ...(flushed ? [{ id: 'q2', at: at(3), type: 'text', text }] : []),
    ],
  } }));
  await page.reload();
  await page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true }).click();
  const log = page.getByRole('log');
  await expect(log.getByRole('status').filter({ hasText: text })).toBeVisible();
  await expect(log).not.toContainText('do-not-render');
  flushed = true;
  await expect(log.getByRole('status').filter({ hasText: text })).toHaveCount(0, { timeout: 10000 });
  await expect(log.getByText(text, { exact: true })).toHaveCount(1);
});

test('group attachments and floating composer keep the last message readable', async ({ page }) => {
  const base = 'C:\\User\\.floq\\attachments\\3331862e-58a2-45b8-83f5-66604ccaa621\\';
  await openGroup(page, 'dark', [...Array.from({ length: 30 }, (_, i) => 'Message ' + i),
    "Check this\n\nAttached files:\n'" + base + "image.png'\n'" + base + "missing.png'\n'" + base + "project notes.pdf'"]);
  const log = page.getByRole('log');
  const preview = log.getByRole('button', { name: 'Preview image.png' });
  await expect(preview).toBeEnabled();
  await expect(log.getByText('Preview unavailable')).toBeVisible();
  await expect(log).not.toContainText('.floq');
  await preview.click();
  await expect(page.locator('[data-slot=dialog-content] img[alt="image.png"]')).toBeVisible();
  await page.keyboard.press('Escape');
  const field = page.getByRole('textbox', { name: 'Message Storefront' });
  await field.fill('Line one\nLine two\nLine three');
  const composer = page.locator('.group-dock .composer');
  await expect(composer).not.toHaveCSS('backdrop-filter', 'none');
  await expect.poll(async () => {
    const file = await log.getByRole('button', { name: 'Save project notes.pdf' }).boundingBox();
    const box = await composer.boundingBox();
    return file && box && file.y + file.height < box.y;
  }).toBe(true);
  await log.focus();
  await expect(log).toHaveCSS('outline-style', 'none');
  await expect(log).not.toHaveCSS('box-shadow', /inset 0px 0px 0px 2px/);
});

for (const theme of ['dark', 'light']) test(`a project opens as a group chat with everyone in it (${theme})`, async ({ page }) => {
  const sent = await openGroup(page, theme);
  const log = page.getByRole('log');
  await expect(log.getByRole('article', { name: 'Nova' })).toContainText('Plan:');
  await expect(log.locator('.mention-chip', { hasText: 'Rex' })).toBeVisible();
  // What it did and said on the way, not only the answer.
  await expect(log.getByText('I look at the cart first.')).toBeVisible();
  await log.getByRole('button', { name: /Ran 1 command, read 1 file/ }).click();
  await expect(log.getByText('npm test')).toBeVisible();
  await log.locator('.mention-chip', { hasText: 'Rex' }).hover();
  await expect(page.locator('[data-slot=hover-card-content]')).toContainText('Joins when named');
  await page.screenshot({ path: `.tmp/shots/group-mention-${theme}.png` });
  await page.mouse.move(5, 5);
  await expect(log.getByText('Joining the group')).toBeVisible();
  await page.getByRole('button', { name: 'People: 3' }).click();
  await expect(page.getByRole('complementary', { name: 'People' })).toContainText('Joins when named');
  await page.screenshot({ path: `.tmp/shots/group-${theme}.png` });
  // Names are offered while they are written.
  const field = page.getByRole('textbox', { name: 'Message Storefront' });
  await field.pressSequentially('@re');
  await expect(page.getByRole('option', { name: 'Rex' })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: `.tmp/shots/group-names-${theme}.png` });
  await page.keyboard.press('Enter');
  await expect(field.locator('.mention-chip')).toHaveText('Rex');
  await expect(page.getByRole('list', { name: 'What they run on' }).getByRole('button', { name: /Model: Codex/ })).toBeVisible();
  await field.pressSequentially('how is it going?');
  await page.keyboard.press('Enter');
  await expect.poll(() => sent).toEqual(['@Rex how is it going?']);
  await expect(field.locator('.mention-chip')).toHaveCount(0);
  // Written in full, a name needs no picking; the second line stays a second line.
  await field.pressSequentially('@nova and me@rex.io');
  await page.keyboard.press('Shift+Enter');
  await field.pressSequentially('second');
  await expect(field.locator('.mention-chip')).toHaveText(['Nova']);
  await page.screenshot({ path: `.tmp/shots/group-field-${theme}.png` });
  await page.keyboard.press('Enter');
  await expect.poll(() => sent[1]).toBe('@Nova and me@rex.io\nsecond');
  // Someone's own chat, and back.
  await page.getByRole('complementary', { name: 'People' }).getByRole('button', { name: /Helper/ }).click();
  await expect(page.getByRole('textbox', { name: 'Message Helper' })).toBeVisible();
  await page.getByRole('button', { name: 'Group', exact: true }).click();
  await expect(field).toBeVisible();
  // The project in the sidebar is the group, also after someone's chat was open over it.
  await page.getByRole('complementary', { name: 'People' }).getByRole('button', { name: /Helper/ }).click();
  await expect(page.getByRole('textbox', { name: 'Message Helper' })).toBeVisible();
  await page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true }).click();
  await expect(field).toBeVisible();
});

test('a named bot opens its own page, which leads back to the group', async ({ page }) => {
  await openGroup(page);
  const sidebar = page.locator('[data-slot=sidebar-inner]');
  const back = page.getByRole('button', { name: 'Group', exact: true });
  await page.getByRole('log').locator('.mention-chip', { hasText: 'Nova' }).click();
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'bot');
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toBeVisible();
  await page.screenshot({ path: '.tmp/shots/bot-from-group.png' });
  await back.click();
  await expect(page.getByRole('region', { name: 'Group chat of Storefront' })).toBeVisible();
  // Opened from the sidebar it is just the bot.
  await sidebar.getByText('Nova', { exact: true }).click();
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'bot');
  await expect(back).toHaveCount(0);
  await sidebar.getByText('Storefront', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Group chat of Storefront' })).toBeVisible();
});

test('who a bot recruited is an agent, apart from the bots of the user', async ({ page }) => {
  await openGroup(page);
  const sidebar = page.locator('[data-slot=sidebar-inner]');
  const lists = sidebar.locator('[data-sidebar=group]');
  await page.route('**/v1/bots', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { bots: [['nova', 'Nova', null], ['scout', 'StackScout', 'b-nova']].map(([id, name, by]) => ({ id: `b-${id}`, name, job: '', instructions: '', avatarSeed: `face:${id}`, provider: 'claude', model: null, effort: null, canRecruit: true, recruitedBy: by, projectId: null, createdAt: now, updatedAt: now })) } }));
  await page.reload();
  await expect(lists.filter({ hasText: 'Recruited agents' })).toContainText('StackScoutRecruited by Nova');
  await expect(lists.filter({ hasText: 'Recruited agents' })).not.toContainText('NovaReady');
  await expect(lists.filter({ has: page.getByRole('heading', { name: 'Bots', exact: true }) })).not.toContainText('StackScout');
  await sidebar.getByText('StackScout', { exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'About StackScout' })).toContainText('Recruited by Nova');
  await page.screenshot({ path: '.tmp/shots/recruited.png' });
});

test('a message written while the bot works stands below the work so far', async ({ page }) => {
  await openGroup(page);
  const log = page.getByRole('log');
  const tool = (id: string, min: number, name: string, status: string, title: string | null) => ({ id, at: at(min), type: 'tool', tool: { name, kind: 'other', status, target: title, title, command: null, output: null, outputCut: false, files: [], plan: [], questions: [] } });
  const first = [{ id: 'q1', at: at(5), type: 'user', text: 'find it', images: 0 }, { id: 'q2', at: at(4.9), type: 'text', text: 'I look for the scanner.' }, tool('q3', 4.8, 'REPL', 'done', 'Search the catalog')];
  let read = false;
  await page.route('**/v1/channels/g1/messages*', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { working: ['s-main'], messages: [['m11', 11, 5.1, '@Nova find it'], ['m12', 12, 4, 'and install it']].map(([id, seq, min, body]) => ({ id, seq, authorKind: 'user', authorId: null, body, mentions: [], createdAt: at(min as number) })) } }));
  await page.route('**/v1/inbox/agents/s-main/transcript*', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { state: 'ok', status: 'working', stamp: String(read), cut: false, entries: read
    ? [...first, { id: 'q5', at: at(3), type: 'user', text: 'and install it', images: 0 }, { id: 'q6', at: at(2.9), type: 'text', text: 'Installing it too.' }, tool('q7', 2.8, 'Poll', 'running', null)] : [...first, tool('q4', 4.7, 'Poll', 'running', null)] } }));
  await page.reload();
  await page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true }).click();
  const top = async (text: string) => (await log.getByText(text, { exact: true }).first().boundingBox())!.y;
  await expect(log.getByText('Nova reads your message after this step')).toBeVisible();
  await expect(log.getByText('I look for the scanner.')).toHaveCount(1);
  expect(await top('I look for the scanner.')).toBeLessThan(await top('and install it'));
  await expect(log.getByText(/REPL|Poll/)).toHaveCount(0);
  await page.screenshot({ path: '.tmp/shots/steer-waiting.png' });
  read = true;
  await expect(log.getByText('Installing it too.')).toBeVisible({ timeout: 10_000 });
  await expect(log.getByText('reads your message')).toHaveCount(0);
  expect(await top('I look for the scanner.')).toBeLessThan(await top('and install it'));
  expect(await top('and install it')).toBeLessThan(await top('Installing it too.'));
  await expect(log.getByText('I look for the scanner.')).toHaveCount(1);
  await page.screenshot({ path: '.tmp/shots/steer-read.png' });
});

for (const theme of ['dark', 'light']) test(`administrator rights are asked with the exact command (${theme})`, async ({ page }) => {
  const who = { id: 's-main', name: 'Nova', provider: 'claude', projectId: 'p1', projectName: 'Storefront' };
  const command = 'winget upgrade Python.Python.3.15 --silent --accept-package-agreements';
  await openGroup(page, theme);
  await page.route('**/v1/approvals', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { approvals: [{ id: 'A1', requester: who, target: who, action: command, detail: 'Folder: C:\\Projects\\shop\nUpdates Python to 3.15.3', irreversible: true, admin: true, createdAt: at(0), expiresAt: at(-600), remainingMs: 600_000, timeoutMs: 600_000 }] } }));
  const dialog = page.getByRole('dialog', { name: 'Approval needed' });
  await expect(dialog.getByText(command, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText('Runs as administrator on this computer')).toBeVisible();
  await expect(dialog.getByText('This agent wants Floq to run this command as administrator:')).toBeVisible();
  await page.screenshot({ path: `.tmp/shots/admin-${theme}.png` });
});

test('a sent message shows at once, and starts the count of who works again', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await openGroup(page);
  const log = page.getByRole('log'), seconds = log.locator('.live-line span.tabular-nums');
  await page.route('**/v1/channels/g1/messages', async (route) => { if (route.request().method() === 'POST') await held; return route.fallback(); });
  // Nova named Rex seven minutes ago.
  await expect(seconds).toHaveText(/^7m/);
  await page.getByRole('textbox', { name: 'Message Storefront' }).pressSequentially('and the tests too');
  await page.keyboard.press('Enter');
  await expect(log.getByText('and the tests too')).toHaveCount(1, { timeout: 1000 });
  await page.waitForTimeout(3000);
  await expect(log.getByText('and the tests too')).toHaveCount(1);
  release();
  await expect(seconds).toHaveText(/^\d+s$/);
  await expect(log.getByText('and the tests too')).toHaveCount(1);
});

test('chat and canvas are two views of a project, and it opens in the one used last', async ({ page }) => {
  await open(page);
  const views = page.getByRole('group', { name: 'View of the project' });
  const project = page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true });
  await project.click();
  await expect(views.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'chat');
  await views.getByRole('button', { name: 'Canvas' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'canvas');
  await page.locator('.app-rail').getByRole('button', { name: /^Home/ }).click();
  await expect(views).toHaveCount(0);
  await project.click();
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'canvas');
  await views.getByRole('button', { name: 'Chat' }).click();
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'chat');
});

for (const theme of ['dark', 'light']) test(`dismissed agents wait out of the way, with their chat to read and a way back (${theme})`, async ({ page }) => {
  await openGroup(page, theme);
  const headers = { 'access-control-allow-origin': '*' };
  const kept = (id: string, title: string, botId: string, min: number) => ({ ...agent(id, title, 's-main'), botId, archived: true, createdAt: at(min), startedAt: at(min) });
  let back = false;
  await page.route('**/v1/sessions*', (route) => route.fulfill({ headers, json: { sessions: [...SESSIONS, { ...kept('s-design', 'DesignScout', 'b-design', 30), archived: !back }, kept('s-motion', 'MotionScout', 'b-motion', 50)] } }));
  await page.route('**/v1/bots', (route) => route.fulfill({ headers, json: { bots: [['nova', 'Nova', null], ['stack', 'StackScout', 'b-nova'], ['motion', 'MotionScout', 'b-nova'], ['design', 'DesignScout', 'b-nova']].map(([id, name, by]) => ({ id: `b-${id}`, name, job: '', instructions: '', avatarSeed: `face:${id}`, provider: 'claude', model: null, effort: null, canRecruit: true, recruitedBy: by, projectId: null, createdAt: now, updatedAt: now })) } }));
  await page.route('**/v1/inbox/agents/s-design/transcript*', (route) => route.fulfill({ headers, json: { state: 'ok', status: 'asleep', stamp: '1', cut: false, entries: [
    { id: 'd1', at: at(30), type: 'user', text: `[Message from agent Nova (session ${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)})] Find how skills are installed`, images: 0 },
    { id: 'd2', at: at(29), type: 'tool', tool: { name: 'WebFetch', kind: 'web', status: 'done', target: 'https://opencode.ai/docs/skills/', title: null, command: null, output: 'See https://opencode.ai/docs/.', outputCut: false, files: [], plan: [], questions: [] } },
    { id: 'd3', at: at(28), type: 'text', text: 'Skills live in a folder, see https://opencode.ai/docs/skills/.' }] } }));
  await page.route('**/v1/sessions/s-design/resume', (route) => { if (route.request().method() === 'OPTIONS') return route.fallback(); back = true; return route.fulfill({ headers, json: { session: { ...agent('s-design', 'DesignScout', 's-main'), botId: 'b-design', state: 'running' } } }); });
  await page.evaluate(() => { (window as unknown as { opened: string[] }).opened = []; });
  await page.reload();
  await page.evaluate(() => { const w = window as unknown as { opened: string[] }; w.opened = []; window.open = ((url: string) => { w.opened.push(url); return null; }) as typeof window.open; });
  const sidebar = page.locator('[data-slot=sidebar-inner]');
  await expect(sidebar.locator('[data-sidebar=group]').filter({ hasText: 'Recruited agents' })).toContainText('StackScout');
  const toggle = sidebar.getByRole('button', { name: 'Dismissed agents: 2' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.screenshot({ path: `.tmp/shots/dismissed-closed-${theme}.png` });
  await toggle.click();
  // The one dismissed last comes first.
  await expect(sidebar.locator('.bot-list-row[data-state=dismissed] .bot-list-name')).toHaveText(['DesignScout', 'MotionScout']);
  await sidebar.getByRole('button', { name: /^DesignScout/ }).click();
  const log = page.getByRole('log');
  await expect(log.getByText('Find how skills are installed')).toBeVisible();
  await expect(page.getByText('DesignScout was dismissed.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /Message/ })).toHaveCount(0);
  const step = log.locator('.chat-fold').getByRole('link', { name: 'https://opencode.ai/docs/skills/' });
  await step.click();
  await log.locator('.chat-text').getByRole('link').click();
  await log.getByRole('button', { name: 'Looked up' }).click();
  await log.locator('.chat-output').getByRole('link', { name: 'https://opencode.ai/docs/' }).click();
  expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(['https://opencode.ai/docs/skills/', 'https://opencode.ai/docs/skills/', 'https://opencode.ai/docs/']);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `.tmp/shots/dismissed-${theme}.png` });
  await page.getByRole('button', { name: 'Bring back' }).click();
  await expect(page.getByText('DesignScout was dismissed.')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /DesignScout/ })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Dismissed agents: 1' })).toBeVisible();
});

test('what is written to a bot directly stays in the group when its work is over', async ({ page }) => {
  await openGroup(page);
  const headers = { 'access-control-allow-origin': '*' }, log = page.getByRole('log');
  let over = false;
  await page.route('**/v1/channels/g1/messages*', (route) => route.fulfill({ headers, json: { working: over ? [] : ['s-main'], messages: [
    { id: 'm11', seq: 11, authorKind: 'user', authorId: null, body: 'nice', mentions: [], createdAt: at(9) }, { id: 'm12', seq: 12, authorKind: 'agent', authorId: 's-main', body: 'Glad you like it.', mentions: [], createdAt: at(8) }] } }));
  await page.route('**/v1/inbox/agents/s-main/transcript*', (route) => route.fulfill({ headers, json: { state: 'ok', status: over ? 'idle' : 'working', stamp: String(over), cut: false, entries: [
    { id: 'q1', at: at(8.9), type: 'user', text: '[Message from User] [Group chat of the project Storefront] User to you: nice\n(You are Nova. Everyone in the group reads your final reply; it is posted by itself.)', images: 0 }, { id: 'q2', at: at(8.1), type: 'text', text: 'Glad you like it.' },
    { id: 'q3', at: at(5), type: 'user', text: 'why not for all agents?', images: 0 }, { id: 'q4', at: at(4.9), type: 'text', text: 'I look where each one keeps its skills.' }, ...(over ? [{ id: 'q5', at: at(2), type: 'text', text: 'All 28 are there now.' }] : [])] } }));
  await page.reload();
  await page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true }).click();
  await expect(log.getByText('I look where each one keeps its skills.')).toHaveCount(1);
  await expect(log.getByText('why not for all agents?')).toHaveCount(1);
  over = true;
  await expect(log.getByText('All 28 are there now.')).toHaveCount(1, { timeout: 15_000 });
  await expect(log.getByText('Working', { exact: true })).toHaveCount(0);
  await expect(log.getByText('why not for all agents?')).toHaveCount(1);
  await expect(log.getByText('I look where each one keeps its skills.')).toHaveCount(1);
  await page.screenshot({ path: '.tmp/shots/group-direct.png' });
});

for (const theme of ['dark', 'light']) test(`helpers fold under the bots, files are at hand, an answered request says so (${theme})`, async ({ page }) => {
  await openGroup(page, theme);
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const extra = [
    { id: 'm3', seq: 3, authorKind: 'agent', authorId: 's-helper', authorName: 'Helper', body: 'Cart totals checked.\n\nEverything adds up.', mentions: [], createdAt: at(6) },
    { id: 'm4', seq: 4, authorKind: 'agent', authorId: 's-main', body: 'The helper is done. Ask @Rex for the rest.', mentions: ['b-rex'], createdAt: at(1) },
  ];
  await page.route('**/v1/channels/g1/messages*', async (route) => route.fulfill({ headers, json: { working: [], messages: [
    { id: 'm1', seq: 1, authorKind: 'user', authorId: null, body: '@Nova check the cart', mentions: ['s-main'], createdAt: at(9) }, ...extra] } }));
  // The inbox was read before the answer was stored: it still says pending.
  const item = { id: 'a:AAAA', refId: 'AAAA', kind: 'approval', title: 'git push origin main', body: null, createdAt: at(0.5), read: false, pending: true, status: 'pending', sessionId: 's-main', sessionTitle: 'Main agent', projectId: 'p1', level: null, category: null };
  await page.route('**/v1/inbox?*', (route) => route.fulfill({ headers, json: { items: [item] } }));
  await page.route('**/v1/approvals/AAAA/resolve', (route) => (route.request().method() === 'OPTIONS' ? route.fulfill({ headers }) : route.fulfill({ status: 409, headers, json: { error: { code: 'not_pending', message: 'That approval request is no longer pending (it may have expired)', details: { status: 'consumed' } } } })));
  await page.route('**/v1/projects/p1/artifacts*', (route) => route.fulfill({ headers, json: { dir: '/w/Artifacts/storefront', entries: [{ path: 'report.md', name: 'report.md', size: 2048, modifiedAt: Date.now() - 300_000 }], truncated: false } }));
  await page.reload();
  await page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true }).click();
  const log = page.getByRole('log');
  const row = log.getByRole('button', { name: /Helper reported/ });
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(log.getByRole('article', { name: 'Helper' })).toHaveCount(0);
  await expect(log.getByRole('article', { name: 'Nova', exact: true })).toContainText('The helper is done.');
  await expect(log.getByRole('button', { name: 'Allow' })).toBeVisible();
  await page.screenshot({ path: `.tmp/shots/group-helpers-${theme}.png` });
  await row.click();
  await expect(log.getByRole('article', { name: 'Helper' })).toContainText('Everything adds up.');
  // Answered somewhere else meanwhile: how it really ended, and it does not wait again.
  await log.getByRole('button', { name: 'Allow' }).click();
  await expect(log.getByRole('button', { name: 'Allow' })).toHaveCount(0);
  await expect(log.getByText('Expired')).toHaveCount(0);
  // One button for what was made: two sections in one panel.
  await page.getByRole('button', { name: 'Changes and artifacts' }).click();
  const panel = page.getByRole('complementary', { name: 'Changes and artifacts' });
  await expect(panel.getByRole('tab')).toHaveText(['Changes', 'Artifacts']);
  await expect(panel.getByRole('tab', { name: 'Changes' })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: `.tmp/shots/group-changes-${theme}.png` });
  await panel.getByRole('tab', { name: 'Artifacts' }).click();
  await expect(panel.getByText('report.md')).toBeVisible();
  await page.screenshot({ path: `.tmp/shots/group-artifacts-${theme}.png` });
  await page.getByRole('button', { name: 'Changes and artifacts' }).click();
  await expect(panel).toHaveCount(0);
});

test('a bot that woke up shows its steps in the group, also after it brought in a helper', async ({ page }) => {
  await openGroup(page);
  const headers = { 'access-control-allow-origin': '*' }, log = page.getByRole('log');
  await page.route('**/v1/channels/g1/messages*', (route) => route.fulfill({ headers, json: { working: ['s-main'], messages: [
    { id: 'm20', seq: 20, authorKind: 'user', authorId: null, body: '@Nova measure the disk', mentions: ['s-main'], createdAt: at(5) },
    { id: 'm21', seq: 21, authorKind: 'system', authorId: null, body: 'Nova brought in GpuScout', mentions: [], createdAt: at(1) }] } }));
  await page.route('**/v1/inbox/agents/s-main/transcript*', (route) => route.fulfill({ headers, json: { state: 'ok', status: 'working', stamp: '1', cut: false, entries: [
    { id: 'w1', at: at(4.9), type: 'user', text: '[Floq DONE from subagent WinScout (0)] All read.', images: 0 },
    { id: 'w2', at: at(4), type: 'text', text: 'I read the report first.' },
    { id: 'w3', at: at(2), type: 'tool', tool: { name: 'Bash', kind: 'command', status: 'running', target: null, title: null, command: 'python sz.py', output: null, outputCut: false, files: [], plan: [], questions: [] } }] } }));
  await page.reload();
  await page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true }).click();
  await expect(log.getByText('I read the report first.')).toBeVisible();
  await expect(log.getByText(/python sz\.py/).first()).toBeVisible();
  // Counted from when it began, not from when the page opened.
  await expect(log.locator('.live-line').last()).toContainText(/[45]m/);
  await page.screenshot({ path: '.tmp/shots/group-woke.png' });
});

test('direct chat shows the saved image and opens the preview', async ({ page }) => {
  await openGroup(page);
  const body = "Check this\n\nAttached files:\n'C:\\User\\.floq\\attachments\\3331862e-58a2-45b8-83f5-66604ccaa621\\image.png'";
  await page.route('**/v1/inbox/agents/s-main/messages*', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { provider: 'claude', messages: [{ id: 'photo', kind: 'message', eventKind: 'composer', direction: 'user', body, createdAt: now, status: null, data: null }] },
  }));
  await page.getByRole('log').locator('.mention-chip', { hasText: 'Nova' }).click();
  const preview = page.getByRole('button', { name: 'Preview image.png' });
  await expect(preview).toBeEnabled();
  await expect(page.locator('.chat-bubble').filter({ has: preview })).not.toContainText('.floq');
  await preview.click();
  await expect(page.locator('[data-slot=dialog-content] img[alt="image.png"]')).toBeVisible();
});

test('copy code keeps indentation and literal characters in a group', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const code = 'if (a < b && b > 0) {\n  send("@Nova");\n}';
  await openGroup(page, 'dark', ['Inline `x`\n\n```js\n' + code + '\n```']);
  const button = page.getByRole('log').getByRole('button', { name: 'Copy code' });
  await button.click();
  await expect(page.getByRole('button', { name: 'Copied!' })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replace(/\r\n/g, '\n')).toBe(code);
});

test('chat browser pins to a group and shares only on request', async ({ page }) => {
  test.setTimeout(60000);
  const sent = await openGroup(page);
  const controls: Array<{ sessionId: string; result?: string; stop?: boolean }> = [];
  await page.route('**/v1/browser/chat', route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
    controls.push(route.request().postDataJSON());
    return route.fulfill({ headers, json: { request: controls.length === 1 ? { id: 'a', args: ['go', 'https://example.org/next'] } : null } });
  });
  await page.evaluate(() => {
    let current = '';
    Object.assign(window, { isTauri: true, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} }, __TAURI_INTERNALS__: {
      transformCallback: () => 1, unregisterCallback: () => {},
      invoke: async (name: string, data: { action: string; url?: string }) => {
        if (name !== 'chat_browser') return;
        if (data.action === 'close') current = '';
        if (data.url) current = data.url;
        return current;
      },
    } });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Open browser').click();
  await button('Add browser to group').click();
  const address = page.getByRole('textbox', { name: 'Browser address' });
  await address.fill('example.org/docs');
  await address.press('Enter');
  await expect(address).toHaveValue('https://example.org/docs');
  expect(sent).toEqual([]);
  page.once('dialog', (d) => d.accept());
  await button('Share link').click();
  await expect.poll(() => sent[0]).toBe('https://example.org/docs');
  page.once('dialog', d => d.accept());
  await page.getByLabel('Browser control').selectOption('s-main');
  await expect.poll(() => controls.some(c => c.sessionId === 's-main' && c.result === 'https://example.org/next')).toBe(true);
  await button('Take control').click();
  await expect.poll(() => controls.some(c => c.stop)).toBe(true);
  await button('Close browser').click();
  await page.evaluate(() => { Object.assign(window, { isTauri: false }); });
  await page.getByRole('log').locator('.mention-chip', { hasText: 'Nova' }).first().click();
  await expect(address).toHaveCount(0);
  await button('Open browser').click();
  await expect(address).toBeVisible();
  await expect(button('Add browser to group')).toHaveCount(0);
  await button('Close browser').click();
  await button('Group').click();
  await button('Remove browser from group').click();
  await button('Close browser').click();
  await expect(address).toHaveCount(0);
});

test('chat browser actions operate on visible fields without exposing passwords', async ({ page }) => {
  await page.setContent('<input placeholder="City"><input type="password" value="hidden"><button onclick="document.title=document.querySelector(\'input\').value">Apply</button>');
  const script = readFileSync('src-tauri/src/chat_page.js', 'utf8');
  const run = (...args: string[]) => page.evaluate<string>('(' + script + ')(' + JSON.stringify(args) + ')');
  expect(await run('read')).toContain('City');
  expect(await run('read')).not.toContain('hidden');
  expect(await run('fill', '2', 'blocked')).toContain('requires the user');
  expect(await run('fill', '1', 'Sao Paulo')).toBe('Filled');
  expect(await run('click', '3')).toBe('Clicked');
  await expect(page).toHaveTitle('Sao Paulo');
});

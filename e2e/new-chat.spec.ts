import { expect, test, type Page } from '@playwright/test';

const user = { id: 'u', name: 'Ari', email: 'ari@example.test' };
const org = { id: 'o', name: 'Ari', slug: 'ari', role: 'owner', members: [{ ...user, role: 'owner' }] };
const project = (id: string, name: string) => ({ id, name, organizationId: org.id, createdAt: '2026-11-09T12:00:00.000Z', workspaces: [] });

async function open(page: Page, projects: ReturnType<typeof project>[], failCreate = false, slow = 0) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.addInitScript((user) => localStorage.setItem('floq.connection', JSON.stringify({ baseUrl: 'https://runtime.new-chat.test', token: 't', user })), user);
  await page.route('https://runtime.new-chat.test/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let status = 200;
    let value: unknown = path === '/api/auth/get-session' ? { user }
      : path === '/v1/organizations' ? { organizations: [org] }
      : path === '/v1/sessions' ? { sessions: [] }
      : path === '/v1/projects' ? { projects }
      : path === '/v1/info' ? { server: { name: 'floq-runtime', version: '0', providers: ['opencode'], capabilities: ['bots'] }, providers: [{ id: 'opencode', available: true, models: [{ id: 'default', label: 'Default' }, { id: 'opencode/big-pickle', label: 'Big Pickle' }] }] }
      : {};
    if (request.method() === 'POST') {
      posts.push({ path, body: request.postDataJSON() ?? {} });
      if (path === '/v1/sessions') {
        await new Promise((done) => setTimeout(done, slow));
        if (failCreate) { status = 507; value = { error: { code: 'disk', message: 'No room for a new chat' } }; }
        else value = { session: { id: 's1', title: 'Hello', provider: 'opencode', state: 'running', botId: 'bot-1' } };
      }
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  });
  await page.goto('/e2e/harness/new-chat.html');
  await expect(page.getByRole('heading', { name: 'Hi, I am Nova.' })).toBeVisible();
  return posts;
}

const sessions = (posts: Awaited<ReturnType<typeof open>>) => posts.filter((p) => p.path === '/v1/sessions').map((p) => p.body);

test('a chat starts at once and belongs to no project, however many there are', async ({ page }) => {
  const posts = await open(page, [project('a', 'Alpha'), project('b', 'Beta')]);
  await page.getByRole('textbox', { name: 'Message Nova' }).fill('Hello');
  await page.keyboard.press('Enter');
  await expect.poll(() => sessions(posts)).toEqual([{ provider: 'opencode', botId: 'bot-1', prompt: 'Hello', title: 'Hello' }]);
  expect(posts.filter((p) => p.path === '/v1/projects')).toEqual([]);
});

test('the first message shows as sent at once, and is back in the field when it could not start', async ({ page }) => {
  await open(page, [], true, 1500);
  await page.getByRole('textbox', { name: 'Message Nova' }).fill('oi');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('log').getByText('oi', { exact: true })).toBeVisible({ timeout: 1000 });
  await expect(page.getByText('Nova is starting')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toHaveValue('');
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.screenshot({ path: '.tmp/shots/first-message.png' });
  await expect(page.getByRole('alert')).toContainText('No room for a new chat');
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toHaveValue('oi');
});

test('one chat can run on another provider and model than the bot does', async ({ page }) => {
  const posts = await open(page, []);
  await page.getByRole('button', { name: 'Model: OpenCode. Change it' }).click();
  await page.getByPlaceholder('Search models').fill('pickle');
  await page.getByRole('option', { name: 'Big Pickle' }).click();
  await expect(page.getByRole('button', { name: 'Model: OpenCode · Big Pickle. Change it' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message Nova' }).fill('Hello');
  await page.keyboard.press('Enter');
  await expect.poll(() => sessions(posts)[0]?.model).toBe('opencode/big-pickle');
});

test('a runtime that answers late fills the app without a restart', async ({ page }) => {
  let up = false;
  const answered: string[] = [];
  await page.addInitScript((user) => localStorage.setItem('floq.connection', JSON.stringify({ baseUrl: 'https://runtime.late.test', token: 't', user })), user);
  await page.route('https://runtime.late.test/**', async (route) => {
    if (!up) return route.abort('connectionrefused');
    const path = new URL(route.request().url()).pathname;
    answered.push(path);
    const value = path === '/api/auth/get-session' ? { user } : path === '/v1/organizations' ? { organizations: [org] } : path === '/v1/sessions' ? { sessions: [] }
      : path === '/v1/projects' ? { projects: [project('a', 'Alpha')] } : path === '/v1/info' ? { server: { name: 'floq-runtime', version: '0', providers: [], capabilities: ['bots'] }, providers: [] } : {};
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
  });
  await page.goto('/e2e/harness/new-chat.html');
  await expect(page.getByRole('heading', { name: 'Hi, I am Nova.' })).toBeVisible();
  await page.waitForTimeout(1500);
  up = true;
  await expect.poll(() => answered.filter((p) => p === '/v1/info').length, { timeout: 25_000 }).toBeGreaterThan(0);
});

test('welcome composer pastes JFIF with no MIME and starts with only the image', async ({ page }) => {
  const posts = await open(page, []);
  const uploads: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/v1/attachments?*', async route => {
    const request = route.request();
    if (request.method() !== 'PUT') return route.fallback();
    await pending;
    uploads.push(new URL(request.url()).searchParams.get('name')!);
    await route.fulfill({ json: { path: '/home/.floq/attachments/id/photo.jpg', size: request.postDataBuffer()?.length } });
  });
  await page.getByRole('textbox', { name: 'Message Nova' }).evaluate(async field => {
    const blob = await new Promise<Blob>(resolve => document.createElement('canvas').toBlob(b => resolve(b!), 'image/jpeg'));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob], 'photo.JFIF'));
    field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  const preview = page.getByRole('button', { name: 'Preview photo.jpg' });
  await expect(preview.locator('img')).toHaveJSProperty('naturalWidth', 300);
  await page.getByRole('button', { name: 'Send to Nova' }).click();
  const bubble = page.getByRole('log');
  await expect(bubble.getByRole('img', { name: 'photo.jpg' })).toHaveJSProperty('naturalWidth', 300);
  await expect(bubble).not.toContainText('Attached:');
  finish();
  await expect.poll(() => sessions(posts).length).toBe(1);
  expect(uploads).toEqual(['photo.jpg']);
  expect(sessions(posts)[0].prompt).toContain('/home/.floq/attachments/id/photo.jpg');
  expect(sessions(posts)[0].title).toBe('photo.jpg');
});

test('picker upload failure keeps first draft and image for retry', async ({ page }) => {
  const posts = await open(page, []);
  await page.route('**/v1/attachments?*', route => route.fulfill({ status: 413, json: { error: { message: 'Too large' } } }));
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach files' }).click();
  await (await picker).setFiles({ name: 'test.png', mimeType: 'image/png', buffer: Buffer.from('test') });
  const field = page.getByRole('textbox', { name: 'Message Nova' });
  await field.fill('See image');
  await field.press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(field).toHaveValue('See image');
  await page.getByRole('button', { name: 'Remove test.png' }).click();
  expect(sessions(posts)).toHaveLength(0);
});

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
      : path === '/v1/info' ? { server: { name: 'floq-runtime', version: '0', providers: ['opencode'], capabilities: ['bots'] }, providers: [{ id: 'opencode', available: true }] }
      : {};
    if (request.method() === 'POST') {
      posts.push({ path, body: request.postDataJSON() ?? {} });
      if (path === '/v1/projects') {
        await new Promise((done) => setTimeout(done, slow));
        if (failCreate) { status = 507; value = { error: { code: 'disk', message: 'No room for a new project' } }; }
        else value = { project: project('made', 'My project') };
      }
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  });
  await page.goto('/e2e/harness/new-chat.html');
  await expect(page.getByRole('heading', { name: 'Hi, I am Nova.' })).toBeVisible();
  await expect(page.getByRole('button', { name: /project/i }).last()).toBeEnabled();
  return posts;
}

test('the first message makes an empty project when there is none', async ({ page }) => {
  const posts = await open(page, []);
  await page.getByRole('textbox', { name: 'Message Nova' }).fill('Hello');
  await page.keyboard.press('Enter');
  await expect.poll(() => posts.filter((p) => p.path === '/v1/projects').map((p) => p.body.name)).toEqual(['My project']);
  await expect(page.getByRole('button', { name: /My project/ })).toBeVisible();
});

test('the first message shows as sent at once', async ({ page }) => {
  await open(page, [], true, 1500);
  await page.getByRole('textbox', { name: 'Message Nova' }).fill('oi');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('log').getByText('oi', { exact: true })).toBeVisible({ timeout: 1000 });
  await expect(page.getByText('Nova is starting')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toHaveValue('');
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.screenshot({ path: '.tmp/shots/first-message.png' });
  // It could not start: the words are back.
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toHaveValue('oi');
});

test('a project that could not be made is said, and the message stays', async ({ page }) => {
  await open(page, [], true);
  await page.getByRole('textbox', { name: 'Message Nova' }).fill('Hello');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('No room for a new project');
  await expect(page.getByRole('textbox', { name: 'Message Nova' })).toHaveValue('Hello');
});

test('with several projects it asks which one, and makes none', async ({ page }) => {
  const posts = await open(page, [project('a', 'Alpha'), project('b', 'Beta')]);
  await page.getByRole('textbox', { name: 'Message Nova' }).fill('Hello');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Choose the project to work in.');
  expect(posts.filter((p) => p.path === '/v1/projects')).toEqual([]);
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
  await expect(page.getByRole('button', { name: /Alpha/ })).toBeVisible({ timeout: 25_000 });
  await expect.poll(() => answered.filter((p) => p === '/v1/info').length).toBeGreaterThan(0);
});

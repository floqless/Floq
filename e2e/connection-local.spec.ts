import { expect, test, type Page } from '@playwright/test';

const user = { id: 'u', name: 'You', email: 'owner@floq.invalid' };

/** `up.now` decides whether the runtime answers. */
async function open(page: Page, query: string, local = true) {
  const up = { now: false };
  await page.addInitScript(({ user, local }) => {
    localStorage.setItem('floq.connection', JSON.stringify({ baseUrl: 'http://127.0.0.1:8787', token: 't', user }));
    if (local) localStorage.setItem('floq.localRuntimeOwner', '1');
  }, { user, local });
  await page.route('http://127.0.0.1:8787/**', async (route) => {
    if (!up.now) return route.abort('connectionrefused');
    const path = new URL(route.request().url()).pathname;
    const value = path === '/api/auth/get-session' ? { user } : path === '/v1/organizations' ? { organizations: [] } : path === '/v1/sessions' ? { sessions: [] } : path === '/v1/projects' ? { projects: [] } : {};
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
  });
  await page.goto(`/e2e/harness/connection.html${query}`);
  return up;
}
const calls = (page: Page) => page.evaluate(() => (window as any).__calls.map((c: { cmd: string }) => c.cmd));

test('a closed Docker is named, opened with one click, and the app connects by itself', async ({ page }) => {
  const up = await open(page, '?docker=stopped&data=1&installed=docker');
  await expect(page.getByRole('heading', { name: 'Docker is closed' })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Open Docker' }).click();
  await expect(page.getByRole('heading', { name: 'Opening Docker. This can take a minute.' })).toBeVisible();
  expect(await calls(page)).toContain('local_docker_open');
  await page.evaluate(() => { const pc = (window as any).__pc; pc.options.docker.state = 'ready'; pc.running = true; });
  await page.waitForTimeout(4500);
  await expect(page.getByRole('heading', { name: 'Opening Docker. This can take a minute.' }), 'no other message while it starts').toBeVisible();
  up.now = true;
  await page.evaluate(() => { (window as any).__pc.healthy = true; });
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
});

test('a stopped engine is started from the message', async ({ page }) => {
  await open(page, '?docker=ready&data=1&installed=docker');
  await expect(page.getByRole('heading', { name: 'Floq is stopped on this computer' })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Start' }).click();
  await expect.poll(() => calls(page)).toContain('local_runtime_start');
});

test('a server elsewhere keeps the general message', async ({ page }) => {
  await open(page, '?docker=stopped&data=1&installed=docker', false);
  await expect(page.getByText("Can't reach your runtime")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
});

test('the message goes when nobody is signed in any more', async ({ page }) => {
  await open(page, '?docker=ready&data=1&installed=docker', false);
  await expect(page.getByText("Can't reach your runtime")).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('First screen')).toBeVisible();
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
});

test('what is connected is asked again by itself after the engine missed the question', async ({ page }) => {
  let asked = 0;
  let answers = false;
  const up = await open(page, '?docker=ready&data=1&installed=docker');
  up.now = true;
  await page.route('**/v1/providers/status', (route) => (++asked, !answers ? route.abort('connectionrefused') : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })));
  await page.reload();
  await expect(page.getByText('Providers: not checked')).toBeVisible();
  answers = true;
  await expect(page.getByText('Providers: checked')).toBeVisible({ timeout: 15_000 });
  const after = asked;
  await page.waitForTimeout(6000);
  expect(asked, 'and then not any more').toBe(after);
});

test('engine update shows ordered progress, errors and retry without a toast', async ({ page }) => {
  await open(page, '?docker=ready&installed=docker', false);
  await page.evaluate(async () => {
    const w = window as any;
    const invoke = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = (cmd: string, args: unknown) => cmd === 'local_runtime_update'
      ? new Promise((resolve, reject) => { w.finish = resolve; w.fail = reject; }) : invoke(cmd, args);
    const path = '/src/components/notifications/engine-update-host.tsx';
    void (await import(/* @vite-ignore */ path)).updateEngine();
  });
  await page.waitForFunction(() => (window as any).fail);
  await page.evaluate(() => {
    const w = window as any;
    w.__say('Downloading 75%');
    w.__say('Checking the download');
    w.__say("Updating Floq's engine");
  });
  const log = page.getByRole('log');
  await expect(log).toContainText('Downloading 75%');
  await expect(page.locator('[aria-current=step]')).toHaveText('Install engine');
  await page.evaluate(() => (window as any).fail('Installation failed'));
  await expect(log).toContainText('Installation failed');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(log).not.toContainText('Installation failed');
  await page.evaluate(() => (window as any).finish());
  await expect(page.getByRole('heading', { name: 'Engine updated' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

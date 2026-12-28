import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1280, height: 860 } });

async function open(page: Page, query = '') {
  await page.goto('/e2e/harness/local-setup.html?' + query);
  await page.getByRole('button', { name: /Run Floq on this computer/ }).click();
}
const calls = (page: Page, cmd: string) => page.evaluate((c) => (window as any).__calls.filter((x: any) => x.cmd === c), cmd);
const wsl = (page: Page) => page.getByRole('radio', { name: /WSL/ });
const native = (page: Page) => page.getByRole('radio', { name: 'Native' });
const docker = (page: Page) => page.getByRole('radio', { name: /Docker/ });
const next = (page: Page) => page.getByRole('button', { name: 'Continue' });
const start = (page: Page) => page.getByRole('button', { name: 'Download and start' });
const own = (page: Page) => page.getByRole('radio', { name: 'Use my own database' });

test('the first screen has no app footer and claims no connection', async ({ page }) => {
  await page.goto('/e2e/harness/local-setup.html');
  await expect(page.getByRole('heading', { name: 'Get started with Floq' })).toBeVisible();
  await expect(page.locator('[data-slot="app-footer"]')).toHaveCount(0);
  await expect(page.getByText(/Connected through/)).toHaveCount(0);
  await expect(page.getByText('With WSL, Docker or directly on Windows. No account needed.')).toBeVisible();
});

test('WSL is offered first, downloads with one moving line and opens by itself', async ({ page }) => {
  await open(page);
  await expect(wsl(page)).toBeChecked();
  await expect(page.getByText('Not installed on this computer.')).toBeVisible();
  await expect(page.getByText('Agent memory', { exact: true })).toHaveCount(0);
  await next(page).click();
  await start(page).click();
  await expect(page.getByRole('heading', { name: 'Setting up Floq' })).toBeVisible();
  await page.evaluate(() => { for (const n of [10, 42]) (window as any).__say(`Downloading: ${n}% (${n * 14} of 1444 MB)`); });
  await expect(page.getByRole('status').getByText('Downloading: 42% (588 of 1444 MB)')).toBeVisible();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect(page.getByText(/Downloading: 10%/)).toHaveCount(0);
  const [pull] = await calls(page, 'local_runtime_pull');
  expect(pull.args.backend).toBe('wsl');
  await page.evaluate(() => { const w = window as any; Object.assign(w.__pc, { engine: 'WSL', installed: true, options: undefined, url: 'http://127.0.0.1:8790' }); w.__pulled(); });
  await expect(page.getByText('Opened http://127.0.0.1:8790')).toBeVisible();
});

test('Docker that is not installed cannot be started, only installed', async ({ page }) => {
  await open(page);
  await docker(page).click();
  await expect(next(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Install Docker' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open Docker' })).toHaveCount(0);
});

test('Docker that is closed opens with one click and is then ready', async ({ page }) => {
  await open(page, 'docker=stopped');
  await expect(page.getByText('Installed, but closed.')).toBeVisible();
  await docker(page).click();
  await expect(next(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Open Docker' }).click();
  await expect(page.getByText(/Opening Docker/)).toBeVisible();
  expect(await calls(page, 'local_docker_open')).toHaveLength(1);
  await page.evaluate(() => { (window as any).__pc.options.docker = { state: 'ready', name: 'Docker 29.1.3', canOpen: false }; });
  await expect(page.getByText('Ready. Docker 29.1.3 is running.')).toBeVisible({ timeout: 8000 });
  await expect(docker(page)).toBeChecked();
  await next(page).click();
  await expect(page.getByRole('radio', { name: 'Let Floq run Dragonfly' })).toBeChecked();
});

test('an installed Floq waits for a closed Docker and continues by itself', async ({ page }) => {
  await open(page, 'installed=docker&docker=stopped&data=1');
  await expect(page.getByRole('heading', { name: 'Docker is closed' })).toBeVisible();
  await page.getByRole('button', { name: 'Open Docker' }).click();
  await page.evaluate(() => { (window as any).__pc.options.docker = { state: 'ready', name: 'Docker 29.1.3', canOpen: false }; });
  await expect(page.getByText('Opened http://127.0.0.1:8787')).toBeVisible({ timeout: 8000 });
});

test('a WSL that cannot be used says why, and Docker is chosen when it is there', async ({ page }) => {
  await open(page, 'wsl=lowDisk&docker=ready');
  await expect(page.getByText(/Needs 15 GB of free disk space; this PC has 3 GB/)).toBeVisible();
  await expect(docker(page)).toBeChecked();
  await wsl(page).click();
  await expect(next(page)).toBeDisabled();
});

test('without WSL support only Docker is shown', async ({ page }) => {
  await open(page, 'wsl=unsupported&native=unsupported&docker=ready');
  await expect(wsl(page)).toHaveCount(0);
  await expect(native(page)).toHaveCount(0);
  await expect(docker(page)).toBeChecked();
});

test('a failed setup stays on the choice with the reason', async ({ page }) => {
  await open(page);
  await next(page).click();
  await start(page).click();
  await expect(page.getByRole('heading', { name: 'Setting up Floq' })).toBeVisible();
  await page.evaluate(() => (window as any).__pullFailed('The download stopped. Try again to continue where it stopped'));
  await expect(page.getByRole('alert')).toContainText('The download stopped');
  await expect(start(page)).toBeEnabled();
});

for (const [name, query] of [['choice', ''], ['closed', 'docker=stopped'], ['docker', 'docker=ready&wsl=wslNotInstalled']] as const)
  test('screenshot ' + name, async ({ page }) => {
    await open(page, query + '&dark=1');
    await expect(next(page)).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `.tmp/shots/setup-${name}.png` });
  });

test('an engine that misses the first answers still opens', async ({ page }) => {
  await open(page, 'silent=3');
  await next(page).click();
  await start(page).click();
  await page.evaluate(() => { const w = window as any; Object.assign(w.__pc, { engine: 'WSL', installed: true, options: undefined }); w.__pulled(); });
  await expect(page.getByText('Opened http://127.0.0.1:8787')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Native says it has no sandbox, and runs without memory unless asked', async ({ page }) => {
  await open(page, 'dark=1');
  await expect(wsl(page)).toBeChecked();
  await native(page).click();
  await expect(page.getByText(/No sandbox: agents run as you and can reach your files/)).toBeVisible();
  await page.screenshot({ path: '.tmp/shots/engine-choice-dark.png' });
  await next(page).click();
  await start(page).click();
  const [pull] = await calls(page, 'local_runtime_pull');
  expect(pull.args.backend).toBe('native');
  expect(pull.args.memory).toEqual({ kind: 'off' });
  await page.evaluate(() => { const w = window as any; Object.assign(w.__pc, { engine: 'Native', installed: true, options: undefined }); w.__pulled(); });
  await expect(page.getByText('Opened http://127.0.0.1:8787')).toBeVisible();
});

test('Native is chosen when nothing else works, and asks for Git when it is missing', async ({ page }) => {
  await open(page, 'wsl=wslNotInstalled&docker=missing');
  await expect(native(page)).toBeChecked();
  await expect(next(page)).toBeEnabled();
  await page.evaluate(() => { (window as any).__pc.options.native = { state: 'gitMissing', freeBytes: null }; });
  await expect(page.getByRole('button', { name: 'Install Git' })).toBeVisible({ timeout: 12_000 });
  await native(page).click();
  await expect(next(page)).toBeDisabled();
});

test('someone who left Docker for another engine gets the choice, also while Docker is closed', async ({ page }) => {
  await open(page, 'docker=stopped&data=1&choosing=1');
  await expect(page.getByRole('heading', { name: 'Run Floq on this computer' })).toBeVisible();
  await expect(native(page)).toBeEnabled();
  await expect(page.getByText('Your earlier projects on this computer are here.')).toBeVisible();
  await page.screenshot({ path: '.tmp/shots/engine-choice-light.png' });
});

for (const [name, engine] of [['Native', native], ['WSL', wsl]] as const)
  test(`${name} takes the user's own database, after a test of the connection`, async ({ page }) => {
    await open(page, 'dark=1');
    await engine(page).click();
    await next(page).click();
    await expect(page.getByRole('heading', { name: 'Agent memory' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Without memory' })).toBeChecked();
    await expect(page.getByRole('radio', { name: 'Let Floq run Dragonfly' })).toHaveCount(0);
    await own(page).click();
    const address = page.getByLabel('Database address');
    const check = page.getByRole('button', { name: 'Test', exact: true });
    await address.fill('localhost');
    await check.click();
    await expect(page.getByText(/Enter an address like/)).toBeVisible();
    expect(await calls(page, 'local_memory_check')).toHaveLength(0);
    await page.evaluate(() => { (window as any).__memory = 'The database refused the user name or password'; });
    await address.fill('redis://:pw@localhost:6379');
    await check.click();
    await expect(page.getByText('The database refused the user name or password')).toBeVisible();
    await page.screenshot({ path: `.tmp/shots/memory-${name}-refused.png` });
    await page.evaluate(() => { (window as any).__memory = null; });
    await check.click();
    await expect(page.getByText('Connected. This database works for agent memory.')).toBeVisible();
    await expect(address).not.toHaveAttribute('aria-invalid', 'true');
    await page.screenshot({ path: `.tmp/shots/memory-${name}-connected.png` });
    await address.fill('redis://:pw2@localhost:6379');
    await expect(page.getByText('Connected. This database works for agent memory.')).toHaveCount(0);
    await start(page).click();
    const [pull] = await calls(page, 'local_runtime_pull');
    expect(pull.args).toMatchObject({ backend: name.toLowerCase(), memory: { kind: 'external', url: 'redis://:pw2@localhost:6379' } });
  });

test('a refusal keeps the address, and Back returns to the engines', async ({ page }) => {
  await open(page);
  await native(page).click();
  await next(page).click();
  await own(page).click();
  await page.getByLabel('Database address').fill('redis://db:6379');
  await start(page).click();
  await expect(page.getByRole('heading', { name: 'Setting up Floq' })).toBeVisible();
  await page.evaluate(() => (window as any).__pullFailed('The database host was not found. Check the address'));
  await expect(page.getByRole('alert')).toContainText('host was not found');
  await expect(page.getByLabel('Database address')).toHaveValue('redis://db:6379');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(native(page)).toBeChecked();
});

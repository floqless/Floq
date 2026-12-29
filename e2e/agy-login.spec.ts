import { expect, test } from '@playwright/test';

const calls = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __calls: Array<{ name: string; args: unknown }> }).__calls);
const AUTH_URL = 'https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&code_challenge_method=S256';
// Settings > Providers shows one provider at a time, each behind its tab.
const openTab = (page: import('@playwright/test').Page, name: 'Codex' | 'OpenCode' | 'Antigravity') => page.getByRole('tab', { name }).click();

test('Antigravity Google sign-in: URL, paste code, connected, disconnect', async ({ page }) => {
  await page.routeWebSocket('ws://agy.test/stream', (ws) => {
    ws.send(JSON.stringify({ type: 'hello', server: {}, truncated: 0, session: { id: 'login-1', provider: 'antigravity', state: 'running', startedAt: 1, seq: 1 } }));
    ws.send(JSON.stringify({ type: 'output', seq: 1, ts: 1, data: `Open this link in a browser to log in with Google:\r\n  ${AUTH_URL}\r\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\r\n` }));
  });
  await page.goto('/e2e/harness/agy-login.html');
  await expect(page.getByTestId('usable')).toHaveText('');
  await openTab(page, 'Antigravity');
  await expect(page.getByText('Google account (Gemini subscription)')).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with Google' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Connect Antigravity')).toBeVisible();
  await expect(dialog.getByText(/copy the code shown on antigravity\.google/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Open/ }).first()).toBeVisible();
  await dialog.getByLabel('Authorization code').fill('4/0AbCdEf');
  await dialog.getByRole('button', { name: 'Submit code' }).click();
  await expect.poll(async () => (await calls(page)).find((c) => c.name === 'input')?.args).toEqual(['login-1', '4/0AbCdEf\r']);
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.getByTestId('usable')).toHaveText('antigravity');
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect.poll(async () => (await calls(page)).some((c) => c.name === 'logout' && c.args === 'antigravity')).toBe(true);
  await expect(page.getByRole('button', { name: 'Sign in with Google' }).first()).toBeVisible();
});

test('Antigravity login failure text is shown', async ({ page }) => {
  await page.routeWebSocket('ws://agy.test/stream', (ws) => {
    ws.send(JSON.stringify({ type: 'hello', server: {}, truncated: 0, session: { id: 'login-1', provider: 'antigravity', state: 'running', startedAt: 1, seq: 1 } }));
    ws.send(JSON.stringify({ type: 'output', seq: 1, ts: 1, data: 'couldn\'t log in: token exchange failed: invalid_grant\r\n' }));
  });
  await page.goto('/e2e/harness/agy-login.html');
  await openTab(page, 'Antigravity');
  await page.getByRole('button', { name: 'Sign in with Google' }).first().click();
  await expect(page.getByRole('dialog').getByText(/couldn.t log in: token exchange failed/).first()).toBeVisible();
});

test('already signed in shows Connected and makes Antigravity usable without an API key', async ({ page }) => {
  await page.goto('/e2e/harness/agy-login.html?connected=1');
  await expect(page.getByTestId('usable')).toHaveText('antigravity');
  await openTab(page, 'Antigravity');
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
});

test('Codex sign-in enables a mounted provider consumer and agent creation after a delayed import', async ({ page }) => {
  await page.routeWebSocket('ws://agy.test/stream', (ws) => {
    ws.send(JSON.stringify({ type: 'output', seq: 1, ts: 1, data: 'https://auth.openai.com/codex/device\r\nEnter this one-time code: ABCD-EFGH\r\n' }));
  });
  await page.goto('/e2e/harness/agy-login.html?legacy');
  await openTab(page, 'Codex');
  await page.getByRole('button', { name: 'Connect', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Connect Codex')).toBeVisible();
  await page.evaluate(() => {
    const app = window as unknown as { __holdStatus: () => void; __reloadStatus: () => void };
    app.__holdStatus();
    app.__reloadStatus();
  });
  await page.waitForFunction(() => typeof (window as unknown as { __releaseStatus?: () => void }).__releaseStatus === 'function');
  await page.evaluate(() => { (window as unknown as { __codexConnected: boolean }).__codexConnected = true; });
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('usable')).toHaveText('codex');
  await page.evaluate(() => { (window as unknown as { __releaseStatus: () => void }).__releaseStatus(); });
  await page.getByRole('button', { name: 'New test agent' }).click();
  await expect(page.getByRole('radio', { name: 'Codex' })).toBeChecked();
  await page.getByRole('button', { name: 'Create agent' }).click();
  await expect.poll(async () => (await calls(page)).find((call) => call.name === 'createSession')?.args).toMatchObject({ provider: 'codex', projectId: 'test-project' });
});

test('adding a Codex account waits for that login attempt despite a connected primary', async ({ page }) => {
  await page.routeWebSocket('ws://agy.test/stream', () => {});
  await page.goto('/e2e/harness/agy-login.html?codex=1');
  await openTab(page, 'Codex');
  await expect(page.getByText('Primary account').first()).toBeVisible();
  await page.getByRole('region', { name: /^Codex accounts/ }).getByRole('button', { name: 'Add account' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Add Codex account')).toBeVisible();
  await expect.poll(async () => (await calls(page)).filter((call) => call.name === 'codexLoginStatus').length).toBeGreaterThan(1);
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await calls(page)).find((call) => call.name === 'login')?.args).toEqual(['codex', true]);
  await page.evaluate(() => { (window as unknown as { __codexAttempt: string }).__codexAttempt = 'connected'; });
  await expect(page.getByText('Second account')).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('provider settings distinguish model configuration from installed CLIs and Google sign-in', async ({ page }) => {
  await page.goto('/e2e/harness/agy-login.html?opencode=missing&agyKey');
  await openTab(page, 'OpenCode');
  await expect(page.getByText('API key required')).toBeVisible();
  await openTab(page, 'Antigravity');
  await expect(page.getByText('Ready with API key')).toBeVisible();
  await expect(page.getByTestId('usable')).toHaveText('antigravity');
  await page.goto('/e2e/harness/agy-login.html?opencode=unknown');
  await openTab(page, 'OpenCode');
  await expect(page.getByText('Model credentials managed by OpenCode')).toBeVisible();
  await expect(page.getByTestId('usable')).toHaveText('opencode');
});

const E = '\u001b';
const stream = (page: import('@playwright/test').Page, data: string) => page.routeWebSocket('ws://agy.test/stream', (ws) => {
  ws.send(JSON.stringify({ type: 'output', seq: 1, ts: 1, data }));
});

test('the Codex code shows in the dialog with the output of Windows', async ({ page }) => {
  await stream(page, `${E}[2J${E}[H1. Open this link${E}[7;4H${E}[94mhttps://auth.openai.com/codex/device${E}[m${E}[10;1H2. Enter this one-time code${E}[90m (expires in 15 minutes)${E}[11;1H${E}[94m${E}[3CTAV6-W55NZ${E}[90m${E}[13;1HContinue only if you started this`);
  await page.goto('/e2e/harness/agy-login.html');
  await openTab(page, 'Codex');
  await page.getByRole('button', { name: 'Connect', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('TAV6-W55NZ').first()).toBeVisible();
  await expect(dialog.getByText('The code expires in 15 min.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Open sign-in page' })).toBeEnabled();
});

test('a second Google account is added, made active and removed', async ({ page }) => {
  await stream(page, `Open this link:${E}[3;1H  ${AUTH_URL}${E}[6;1HThen paste the authorization code`);
  await page.goto('/e2e/harness/agy-login.html?connected=1&agy2');
  await openTab(page, 'Antigravity');
  await page.getByRole('button', { name: 'Add account' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Add Antigravity account')).toBeVisible();
  await expect(dialog.getByText(/still be signed in to the first Google account/)).toBeVisible();
  await expect(dialog.getByText(/Claude/)).toHaveCount(0);
  await dialog.getByLabel('Authorization code').fill('4/0AbCdEf');
  await dialog.getByRole('button', { name: 'Submit code' }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  expect((await calls(page)).find((c) => c.name === 'login')?.args).toEqual(['antigravity', true]);
  await page.getByRole('button', { name: 'Set Second Google active' }).click();
  await expect.poll(async () => (await calls(page)).find((c) => c.name === 'agyActivate')?.args).toBe('agy_00000002');
  await page.getByRole('button', { name: 'Remove First Google' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('First Google')).toHaveCount(0);
});

test('signing in with the same Google account again says so and stays open', async ({ page }) => {
  await stream(page, `Open this link:\r\n  ${AUTH_URL}\r\nThen paste the authorization code`);
  await page.goto('/e2e/harness/agy-login.html?connected=1&agy2&same');
  await openTab(page, 'Antigravity');
  await page.getByRole('button', { name: 'Add account' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Authorization code').fill('4/0AbCdEf');
  await dialog.getByRole('button', { name: 'Submit code' }).click();
  await expect(dialog.getByText('You signed in to the same account again: First Google')).toBeVisible();
  await page.waitForTimeout(1600);
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible();
});

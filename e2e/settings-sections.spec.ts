import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1280, height: 900 } });

test('Browser section operates the browser and links to its permissions', async ({ page }) => {
  await page.goto('/e2e/harness/settings.html?section=browser');
  await expect(page.getByRole('button', { name: 'Browser' }).first()).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Agent browser', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restart' })).toBeVisible();
  await expect(page.getByText('Internet connection', { exact: true })).toBeVisible();
  await expect(page.locator('.settings-dialog').getByRole('switch')).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: '.tmp/shots/settings-browser.png' });
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByText('Agent browser', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Keep agents working')).toHaveCount(0);
});

test('Providers section holds the usage fallback chain', async ({ page }) => {
  await page.goto('/e2e/harness/settings.html?section=accounts');
  await expect(page.getByText('Keep agents working')).toBeVisible();
  await expect(page.getByText('Smaller Claude model')).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: '.tmp/shots/settings-llm-providers.png' });
  await page.getByRole('switch', { name: 'Keep agents working' }).click();
  expect(await page.evaluate(() => (window as any).__calls.some((c: any) => c.name === 'updateSettings'))).toBe(true);
});

test('Permissions in Settings is a summary without switches, and opens the page', async ({ page }) => {
  await page.goto('/e2e/harness/settings.html?section=permissions-summary');
  const dialog = page.locator('.settings-dialog');
  await expect(dialog.getByText('Claude, Codex, OpenCode, Antigravity')).toBeVisible();
  await expect(dialog.getByRole('switch')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Open Permissions' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Permissions', level: 1 })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Claude runs without asking' })).toBeChecked();
});

test('External access lists the bot once, with its own address, and not its chats', async ({ page }) => {
  await page.goto('/e2e/harness/settings.html?section=agui&theme=dark&bots=1');
  const rows = page.getByRole('list', { name: 'OpenBot ACP commands' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Nova');
  await expect(rows.nth(1)).toContainText('Solo agent');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await rows.nth(0).getByRole('button', { name: 'Copy OpenBot command' }).click();
  await expect(rows.nth(0).getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('--agent nova');
});

test('a switch has the same space around its knob on every side', async ({ page }) => {
  await page.goto('/e2e/harness/settings.html?section=appearance&theme=dark');
  for (const id of ['appearance-custom-cursors', 'performance-reduce-motion']) {
    const gap = await page.locator(`#${id}`).evaluate((el) => {
      const a = el.getBoundingClientRect(); const b = el.firstElementChild!.getBoundingClientRect();
      return { top: b.top - a.top, bottom: a.bottom - b.bottom, side: el.getAttribute('data-state') === 'checked' ? a.right - b.right : b.left - a.left };
    });
    expect(gap).toEqual({ top: 2, bottom: 2, side: 2 });
  }
});

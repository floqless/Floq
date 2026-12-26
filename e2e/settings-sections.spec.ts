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

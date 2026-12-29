import { expect, test } from '@playwright/test';

for (const theme of ['dark', 'light']) test(`compaction with Jev needs a key and says what leaves this computer (${theme})`, async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(`/e2e/harness/settings.html?section=compaction&theme=${theme}`);
  const on = page.getByRole('switch', { name: 'Compact with Jev' });
  await expect(on).toBeDisabled();
  await expect(page.getByText('This sends the conversation to another company.')).toBeVisible();
  await page.screenshot({ path: `.tmp/shots/compaction-off-${theme}.png` });
  await page.getByRole('button', { name: 'Add key for TypeSafe' }).click();
  await page.getByLabel('TypeSafe API key', { exact: true }).fill('synthetic-key');
  await page.keyboard.press('Enter');
  await expect(on).toBeEnabled();
  await on.click();
  await expect(on).toBeChecked();
  await expect(page.getByText('Compact at', { exact: true })).toBeVisible();
  await page.screenshot({ path: `.tmp/shots/compaction-on-${theme}.png` });
  const calls = await page.evaluate(() => (window as unknown as { __calls: { name: string; args: unknown }[] }).__calls.filter((c) => c.name === 'setCompaction').map((c) => c.args));
  expect(calls).toEqual([{ key: true }, { enabled: true }]);
});

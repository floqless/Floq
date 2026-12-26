import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 900, height: 700 } });

test('footer usage meter renders Max, Pro and error fixtures', async ({ page }) => {
  await page.goto('/e2e/harness/usage-footer.html');
  const max = page.getByTestId('max5x');
  await expect(max.getByRole('button', { name: /Show Claude usage details/ })).toContainText('72%');
  await expect(max.getByRole('button', { name: /Show Claude usage details/ })).toContainText('w');
  await expect(page.getByTestId('pro').getByRole('button', { name: /Show Claude usage details/ })).toContainText('72%');
  const bad = page.getByTestId('forbidden').getByRole('button', { name: /Show Claude usage details/ });
  await expect(bad).toContainText('unavailable');
  await expect(bad).toHaveAttribute('title', /missing scope/);
  const trigger = max.getByRole('button', { name: /Show Claude usage details/ });
  await page.setViewportSize({ width: 440, height: 800 });
  await trigger.click();
  // One popover per provider, listing only that provider's accounts.
  const modal = page.getByRole('dialog', { name: 'Claude usage details' });
  await expect(modal).toBeVisible();
  const box = await modal.boundingBox();
  expect(box?.width).toBeLessThanOrEqual(440);
  await expect(modal).toContainText('Claude');
  await expect(modal).toContainText('Primary Claude');
  await expect(modal).toContainText('Reserve Claude');
  await expect(modal).not.toContainText('Codex work');
  await expect(modal).toContainText('72% used');
  await expect(modal).toContainText('Resets in');
  await page.screenshot({ path: '.tmp/shots/usage-footer.png' });
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(trigger).toBeFocused();
  await max.getByRole('button', { name: /Show Codex usage details/ }).click();
  const codex = page.getByRole('dialog', { name: 'Codex usage details' });
  await expect(codex).toContainText('Codex work');
  await expect(codex).toContainText('24% used');
  await expect(codex).not.toContainText('Primary Claude');
});

test('account usage modal exposes loading and retry states', async ({ page }) => {
  await page.goto('/e2e/harness/usage-footer.html?slow=1&error=1');
  await page.getByTestId('max5x').getByRole('button', { name: /Show Claude usage details/ }).click();
  const modal = page.getByRole('dialog', { name: 'Claude usage details' });
  await expect(modal.getByRole('status', { name: 'Loading account usage' })).toBeVisible();
  await expect(modal.getByText('Account usage request failed')).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Retry' })).toBeVisible();
});

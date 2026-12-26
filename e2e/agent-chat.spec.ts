import { expect, test, type Page } from '@playwright/test';

const field = (page: Page) => page.getByRole('textbox', { name: 'Message Infra builder' });
const log = (page: Page) => page.getByRole('log');

test('a sent message is in the chat at once, and the field is free of it', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&fresh=1&send=slow');
  await field(page).fill('And the tests?');
  await page.keyboard.press('Enter');
  await expect(log(page).getByText('And the tests?')).toBeVisible({ timeout: 1000 });
  await expect(field(page)).toHaveValue('');
  await expect(log(page).getByText('Infra builder is starting')).toBeVisible();
  // Still there, once, when the runtime has stored it.
  await expect.poll(() => page.evaluate(() => (window as unknown as { stored: unknown[] }).stored.length)).toBe(2);
  await page.waitForTimeout(500);
  await expect(log(page).getByText('And the tests?')).toHaveCount(1);
});

test('a message that was not sent goes back into the field', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&fresh=1&send=fail');
  await field(page).fill('And the tests?');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(field(page)).toHaveValue('And the tests?');
  await expect(log(page).getByText('And the tests?')).toHaveCount(0);
});

test('an agent that shows nothing for long points at its terminal', async ({ page }) => {
  await page.clock.install();
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&fresh=1');
  await expect(log(page).getByText('Infra builder is starting')).toBeVisible();
  await page.clock.runFor(46_000);
  await expect(log(page).getByText(/has not answered yet/)).toBeVisible();
  await expect(log(page).getByRole('button', { name: 'Open terminal' })).toBeVisible();
  await expect(log(page).getByText('Infra builder is starting')).toHaveCount(0);
});

test('the field has the colour of its box', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&fresh=1');
  await expect(field(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

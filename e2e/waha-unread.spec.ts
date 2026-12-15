// The WhatsApp view opens straight on its skeleton, and writing in a chat reads it.
import { expect, test, type Page } from '@playwright/test';

const open = async (page: Page, query = '') => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/e2e/harness/waha.html' + (query ? '?' + query : ''));
};

test('while WhatsApp connects the view shows the inbox skeleton, never a loading card', async ({ page }) => {
  await open(page, 'state=connecting');
  await expect(page.getByRole('status', { name: 'Loading chats' })).toBeVisible();
  await expect(page.locator('[data-slot="plugin-state"]')).toHaveCount(0);
  await expect(page.getByText('Loading WhatsApp')).toHaveCount(0);
});

test('a normal load never renders the loading card and the chat pane does not move', async ({ page }) => {
  await page.addInitScript(() => {
    const seen = window as unknown as { __card: boolean; __lefts: number[] };
    seen.__card = false; seen.__lefts = [];
    new MutationObserver(() => {
      if (document.querySelector('[data-slot="plugin-state"]')) seen.__card = true;
      const pane = document.querySelector('.wa-list-pane');
      if (pane) seen.__lefts.push(Math.round(pane.getBoundingClientRect().width));
    }).observe(document, { childList: true, subtree: true });
  });
  await open(page);
  await expect(page.locator('.wa-row').first()).toBeVisible();
  const seen = await page.evaluate(() => { const w = window as unknown as { __card: boolean; __lefts: number[] }; return { card: w.__card, widths: [...new Set(w.__lefts)] }; });
  expect(seen.card).toBe(false);
  expect(seen.widths).toHaveLength(1);
});

test('sending a message clears the unread badge of that chat', async ({ page }) => {
  await open(page);
  const row = page.locator('.wa-row', { hasText: 'Marina Costa' });
  await row.click();
  await expect(page.locator('.wa-composer')).toBeVisible();
  await expect(row.locator('.wa-pill')).toHaveCount(0);
  await page.locator('.wa-chat-pane').getByRole('button', { name: 'Menu of Marina Costa' }).click();
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await expect(row.locator('.wa-pill')).toHaveCount(1);
  await page.locator('.wa-cfield textarea').fill('On my way');
  await page.locator('.wa-cfield textarea').press('Enter');
  await expect(row.locator('.wa-pill')).toHaveCount(0);
  await expect(row).not.toHaveClass(/wa-unread/);
});

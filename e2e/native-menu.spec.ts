// The webview's native context menu never shows in the app UI (event is default-prevented) except in editable fields and over selected text.
import { expect, test, type Page } from '@playwright/test';

/** Right-clicks the element and tells whether the page left the default (native menu) alone. */
async function prevented(page: Page, sel: string): Promise<boolean> {
  return page.evaluate((s) => new Promise<boolean>((resolve) => {
    const el = document.querySelector(s)!;
    // runs after the app's document listener (registered earlier, same phase)
    document.addEventListener('contextmenu', (e) => resolve(e.defaultPrevented), { once: true });
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }));
  }), sel);
}

test('native menu: suppressed on app UI, kept in fields and over a selection', async ({ page }) => {
  await page.goto('/e2e/harness/native-menu.html');
  expect(await prevented(page, '#empty')).toBe(true);
  expect(await prevented(page, '#btn')).toBe(true);
  expect(await prevented(page, '#txt')).toBe(true);
  expect(await prevented(page, '#field')).toBe(false);
  expect(await prevented(page, '#area')).toBe(false);
  expect(await prevented(page, '#ce')).toBe(false);
  await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#txt')!); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); });
  expect(await prevented(page, '#txt')).toBe(false); // copy is useful
  expect(await prevented(page, '#empty')).toBe(false); // selection exists
});

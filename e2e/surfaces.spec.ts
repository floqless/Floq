import { expect, test } from '@playwright/test';

// Nothing in the window lets what is behind it show through.
const FLOATING = { settings: 'dialog-content', app: 'dialog-content', stacked: 'dialog-content', plain: 'dialog-content', terminal: 'dialog-content', sheet: 'sheet-content', popover: 'popover-content', menu: 'dropdown-menu-content' };
for (const theme of ['dark', 'light']) {
  for (const [which, slot] of Object.entries(FLOATING)) {
    test(`${which} is solid (${theme})`, async ({ page }) => {
      await page.goto(`/e2e/harness/surfaces.html?dialog=${which}&theme=${theme}`);
      const surfaces = page.locator(`[data-slot="${slot}"]`);
      await expect(surfaces).toHaveCount(which === 'stacked' ? 2 : 1);
      for (const surface of await surfaces.all()) {
        await expect(surface).toHaveCSS('background-color', /^rgb\(/); // rgb() has no alpha
        await expect(surface).toHaveCSS('backdrop-filter', 'none');
        await expect(surface).toHaveCSS('opacity', '1');
      }
      for (const part of ['body', '.floq-titlebar', '[data-slot="sidebar-inner"]', '.floq-right-sidebar']) {
        const color = await page.locator(part).first().evaluate((el) => getComputedStyle(el).backgroundColor);
        expect(color === 'rgba(0, 0, 0, 0)' || /^rgb\(/.test(color), `${part}: ${color}`).toBe(true);
      }
      if (which === 'stacked') await page.screenshot({ path: `.tmp/shots/stacked-${theme}.png` });
    });
  }
}

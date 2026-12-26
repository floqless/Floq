import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1400, height: 900 } });

// The changes panel has two sticky headers: the folder (only when the project has several) stays translucent acrylic,
// and the open file is opaque so the diff scrolling under it cannot show through.
for (const theme of ['light', 'dark']) {
  test(`Changes sticky headers: acrylic folder, opaque open file (${theme})`, async ({ page }) => {
    // The computer's own "transparency effects" setting must not decide the result.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }] });
    await page.goto('/e2e/harness/changes.html?folders=2');
    await page.evaluate((t) => {
      document.documentElement.dataset.nativeMaterial = 'acrylic';
      if (t === 'dark') document.documentElement.classList.add('dark');
    }, theme);
    await page.getByRole('button', { name: /^Changes on / }).click();
    const panel = page.getByRole('region', { name: 'Changes', exact: true });
    await expect(panel.getByText(/files changed/i).first()).toBeVisible();
    const file = panel.getByRole('button', { name: /file-0\.ts/ }).first();
    await expect(file).toHaveAttribute('aria-expanded', 'true'); // the first files open by themselves
    const style = (el: Element) => {
      const c = getComputedStyle(el);
      // rgb() has no fourth number; rgba(), oklab() and color() put the alpha last.
      const alpha = /\/|^rgba/.test(c.backgroundColor) ? Number(c.backgroundColor.match(/[\d.]+/g)!.at(-1)) : 1;
      return { alpha, blur: c.backdropFilter, position: c.position };
    };
    const folder = await panel.locator('section > button.floq-sticky-head').first().evaluate(style);
    expect(folder.position).toBe('sticky');
    expect(folder.alpha).toBeLessThan(1);
    expect(folder.blur).toContain('blur');
    await page.mouse.move(0, 0);
    const open = await file.evaluate(style);
    expect(open.position).toBe('sticky');
    await expect.poll(async () => (await file.evaluate(style)).alpha).toBe(1);
    await page.screenshot({ path: `.tmp/shots/changes-acrylic-${theme}.png` });
  });
}

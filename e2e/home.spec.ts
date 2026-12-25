import { expect, test, type Page } from '@playwright/test';

const open = async (page: Page, query = '') => {
  await page.goto(`/e2e/harness/home.html${query}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
};
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __calls: Array<{ name: string; args: unknown }> }).__calls);
const noHorizontalScroll = (page: Page) => page.evaluate(() => {
  const root = document.querySelector('.home-root') as HTMLElement;
  return root.scrollWidth <= root.clientWidth + 1;
});
const needsYou = (page: Page) => page.getByRole('region', { name: 'Needs you' });

for (const width of [1280, 820, 560]) {
  for (const theme of ['dark', 'light']) {
    test(`Now fits: ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 860 });
      await open(page, `?theme=${theme}&data=long&needs=1`);
      await expect(needsYou(page).getByText('git push origin release')).toBeVisible();
      expect(await noHorizontalScroll(page)).toBe(true);
      await page.screenshot({ path: `.tmp/shots/home-now-${theme}-${width}.png` });
    });
  }
}

test('Now: requests, a question and a failed agent, each with its own number and no Allow button', async ({ page }) => {
  await open(page, '?data=filled&needs=1');
  await expect(needsYou(page).getByText('2 requests · 1 question · 1 failed agent')).toBeVisible();
  await expect(needsYou(page).getByRole('button', { name: /^Review/ })).toHaveCount(2);
  await expect(page.getByRole('button', { name: /allow/i })).toHaveCount(0);
  await needsYou(page).getByRole('button', { name: /^Open agent to answer/ }).click();
  expect(await calls(page)).toContainEqual({ name: 'focusOnCanvas', args: 'c0de0000-0000-4000-8000-00000000f00d' });
});

test('Now asks for no statistics; Usage does when it opens, and a failure stays in that tab', async ({ page }) => {
  await open(page, '?data=filled&needs=1&stats=fail');
  await expect(needsYou(page).getByText('git push origin release')).toBeVisible();
  expect((await calls(page)).filter((c) => c.name === 'opsStats')).toHaveLength(0);
  await page.getByRole('tab', { name: 'Usage' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not load operations data');
  await page.getByRole('tab', { name: 'Now' }).click();
  await expect(needsYou(page).getByText('git push origin release')).toBeVisible();
});

test('says "nothing" only when it could look', async ({ page }) => {
  await open(page, '?data=filled');
  await expect(needsYou(page).getByText('Nothing is waiting for you.')).toBeVisible();
  await open(page, '?data=filled&requests=fail');
  await expect(needsYou(page).getByText(/Could not check everything/)).toBeVisible();
  await expect(needsYou(page).getByText('Nothing is waiting for you.')).toHaveCount(0);
});

test('Usage keeps the filters, totals, charts and lists, and the choice of range survives a tab change', async ({ page }) => {
  await open(page, '?data=filled');
  await page.getByRole('tab', { name: 'Usage' }).click();
  for (const name of ['Overview', 'Token consumption', 'Usage limits', 'Top agents', 'Operations', 'By model', 'By project', 'Tools']) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.getByRole('radio', { name: '30 days' }).click();
  await page.getByRole('radio', { name: 'Cost' }).click();
  await page.getByRole('button', { name: /Questions and approvals/ }).click();
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeFocused();
  await page.getByRole('tab', { name: 'Usage' }).click();
  await expect(page.getByRole('radio', { name: 'Cost' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '30 days' })).toBeChecked();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test('New agent, opening an agent, and the empty states', async ({ page }) => {
  await open(page, '?data=filled');
  await page.getByRole('button', { name: 'New agent' }).click();
  await page.getByRole('region', { name: 'Agents' }).getByRole('button', { name: /^Open Add rate limiting/ }).click();
  expect(await calls(page)).toContainEqual({ name: 'setNewAgentOpen', args: true });
  expect(await calls(page)).toContainEqual({ name: 'focusOnCanvas', args: 'a91e5c22-12f0-4b7b-8f3a-6d0c4e9b7a02' });
  await open(page);
  await page.getByRole('button', { name: 'Add project' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('backdrop is static and decorative', async ({ page }) => {
  await open(page, '?theme=dark');
  const bd = page.locator('.home-backdrop');
  await expect(bd).toHaveAttribute('aria-hidden', 'true');
  expect(await bd.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
});

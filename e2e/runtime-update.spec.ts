import { expect, test, type Page } from '@playwright/test';

// The runtime on this computer cannot replace itself (it has no Docker socket): the desktop app updates it.
const desktop = (page: Page, runtime: { url: string; updateAvailable: boolean }) => page.addInitScript((own) => {
  const w = window as unknown as Record<string, unknown> & { __runtime?: string; __commands: string[] };
  w.__commands = [];
  w.isTauri = true;
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  w.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    invoke: async (command: string) => {
      w.__commands.push(command);
      if (command === 'plugin:app|version') return '1.0.2';
      if (command === 'local_runtime_status') return { engine: 'Docker', version: '1', installed: true, running: true, healthy: true, ...own, updateAvailable: own.updateAvailable && !w.__runtime };
      if (command === 'local_runtime_update') w.__runtime = '1.0.2';
      return null;
    },
  };
}, runtime);
const commands = (page: Page) => page.evaluate(() => (window as unknown as { __commands: string[] }).__commands);
const asked = (page: Page) => page.evaluate(() => (window as unknown as { __calls: { name: string }[] }).__calls.filter((c) => c.name === 'applyUpdate').length);
const update = async (page: Page) => {
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Update' }).click();
};

test('the app updates the runtime it installed on this computer', async ({ page }) => {
  await desktop(page, { url: 'http://127.0.0.1:8787', updateAvailable: true });
  await page.goto('/e2e/harness/settings.html?section=about&admin=1&theme=dark');
  await update(page);
  await expect(page.getByText('Floq Runtime updated to 1.0.2')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Installed 1.0.2 / latest 1.0.2')).toBeVisible();
  expect(await commands(page)).toContain('local_runtime_update');
  expect(await asked(page)).toBe(0);
});

test('a runtime newer than the app waits for the app', async ({ page }) => {
  await desktop(page, { url: 'http://127.0.0.1:8787', updateAvailable: false });
  await page.goto('/e2e/harness/settings.html?section=about&admin=1&latest=1.0.3&theme=dark');
  await expect(page.getByText('Update the Floq app first, then this one.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Update', exact: true })).toHaveCount(0);
});

test('a server the app did not install still updates itself', async ({ page }) => {
  await desktop(page, { url: 'http://127.0.0.1:9999', updateAvailable: true });
  await page.goto('/e2e/harness/settings.html?section=about&admin=1&theme=dark');
  await update(page);
  await expect(page.getByText('Could not update Floq Runtime')).toBeVisible();
  expect(await asked(page)).toBe(1);
  expect(await commands(page)).not.toContain('local_runtime_update');
});

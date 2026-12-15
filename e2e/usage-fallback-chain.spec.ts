import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 720, height: 1000 } });

type Step = { kind: string; enabled: boolean; model?: string; slots?: string[]; excluded?: string[]; ladder?: string[] };
type Sent = { enabled: boolean; swapBack: boolean; steps: Step[]; codexAccounts?: { enabled: boolean; slots: string[] }; codexChain?: { steps: Step[] } };

const open = async (page: Page, query = '') => {
  await page.goto(`/e2e/harness/fallback-chain.html${query}`);
  await expect(page.getByText('Usage limits')).toBeVisible();
};
const sent = async (page: Page): Promise<Sent> => {
  const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ name: string; args: unknown }> }).__calls);
  return (calls.filter((c) => c.name === 'patch').at(-1)!.args as { usageFallback: Sent }).usageFallback;
};
const claudeList = (page: Page) => page.getByRole('list', { name: 'Claude fallback order' });
const codexList = (page: Page) => page.getByRole('list', { name: 'Codex fallback order' });
const step = (page: Page, id: string) => page.locator(`[data-step="${id}"]`);
const WORK = '11111111-1111-1111-1111-111111111111';

test('two chains with cross-provider destinations off by default', async ({ page }) => {
  await open(page);
  await expect(claudeList(page).getByRole('listitem')).toHaveCount(5);
  await expect(codexList(page).locator('[data-step]')).toHaveCount(5);
  await expect(page.locator('#codex-fallback-account')).toBeChecked();
  for (const id of ['usage-fallback-codex', 'usage-fallback-opencode', 'usage-fallback-antigravity', 'codex-fallback-model', 'codex-fallback-claude', 'codex-fallback-opencode', 'codex-fallback-antigravity']) {
    await expect(page.locator(`#${id}`)).not.toBeChecked();
  }
  await expect(page.getByText('can change what you are billed')).toHaveCount(2);
});

test('PATCH payload: reorder and enable keep both chains and mirror codexAccounts', async ({ page }) => {
  await open(page);
  await codexList(page).getByRole('button', { name: 'Move Claude up' }).click();
  await page.locator('#codex-fallback-claude').click();
  await step(page, 'codex-fallback-claude').getByRole('button', { name: 'Claude model' }).click();
  await page.getByRole('menuitem', { name: /Sonnet/ }).click();

  const value = await sent(page);
  expect(value.codexChain!.steps).toEqual([
    { kind: 'account', enabled: true, slots: [] },
    { kind: 'claude', enabled: true, model: 'sonnet' },
    { kind: 'model', enabled: false, ladder: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'] },
    { kind: 'opencode', enabled: false, model: 'auto' },
    { kind: 'antigravity', enabled: false, model: 'auto' },
  ]);
  expect(value.codexAccounts).toEqual({ enabled: true, slots: [] });
  expect(value.steps.map((s) => s.kind)).toEqual(['model', 'account', 'codex', 'opencode', 'antigravity']);

  await claudeList(page).getByRole('button', { name: 'Move OpenCode up' }).click();
  await page.locator('#usage-fallback-opencode').click();
  const next = await sent(page);
  expect(next.steps.map((s) => s.kind)).toEqual(['model', 'account', 'opencode', 'codex', 'antigravity']);
  expect(next.steps[2]).toEqual({ kind: 'opencode', enabled: true, model: 'auto' });
  expect(next.codexChain).toEqual(value.codexChain);
});

test('Codex account order and model ladder', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Move Work account up' }).click();
  expect((await sent(page)).codexAccounts).toEqual({ enabled: true, slots: [WORK, 'primary'] });
  await page.getByRole('checkbox', { name: 'Use Primary account' }).click();
  expect((await sent(page)).codexChain!.steps[0]).toEqual({ kind: 'account', enabled: true, slots: [WORK], excluded: ['primary'] });
  await expect(page.getByRole('checkbox', { name: 'Use Primary account' })).not.toBeChecked(); // unchecked stays unchecked
  await expect(page.getByRole('checkbox', { name: 'Use Work account' })).toBeDisabled(); // at least one stays
  await page.getByRole('checkbox', { name: 'Use Primary account' }).click();
  expect((await sent(page)).codexChain!.steps[0]).toEqual({ kind: 'account', enabled: true, slots: [WORK, 'primary'], excluded: [] });
  await page.getByRole('checkbox', { name: 'Use Primary account' }).click();
  await page.locator('#codex-fallback-account').click();
  expect((await sent(page)).codexAccounts).toEqual({ enabled: false, slots: [WORK] });

  await page.locator('#codex-fallback-model').click();
  const ladder = page.getByRole('list', { name: 'Codex model ladder' });
  await ladder.getByRole('button', { name: 'Move gpt-6.2-sol up' }).click();
  await ladder.getByRole('checkbox', { name: 'Use gpt-5.5' }).click();
  await ladder.getByRole('checkbox', { name: 'Use gpt-6-luna' }).click();
  expect((await sent(page)).codexChain!.steps[1]).toEqual({ kind: 'model', enabled: true, ladder: ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-5.5'] });
});

test('a provider that is not connected is disabled, explained and links to its setup', async ({ page }) => {
  await open(page, '?off=opencode,claude');
  for (const id of ['usage-fallback-opencode', 'codex-fallback-opencode', 'codex-fallback-claude']) {
    await expect(page.locator(`#${id}`)).toBeDisabled();
    await expect(page.getByTestId(`${id}-unavailable`)).toContainText('skipped');
  }
  await expect(page.locator('#codex-fallback-antigravity')).toBeEnabled();
  await expect(page.getByTestId('codex-fallback-antigravity-ready')).toHaveText('Connected');
  await page.getByTestId('codex-fallback-opencode-unavailable').getByRole('button', { name: 'Set up in Vault' }).click();
  const calls = await page.evaluate(() => (window as unknown as { __calls: unknown[] }).__calls);
  expect(calls).toEqual([{ name: 'openSettings', args: 'vault' }]);
});

test('an older runtime gets only the steps it accepts', async ({ page }) => {
  await open(page, '?old=1');
  await expect(claudeList(page).getByRole('listitem')).toHaveCount(3);
  await expect(codexList(page).locator('[data-step]')).toHaveCount(1);
  await page.locator('#codex-fallback-account').click();
  const value = await sent(page);
  expect(value.codexAccounts).toEqual({ enabled: false, slots: [] });
  expect(value.steps).toHaveLength(3);
  expect(value.codexChain).toBeUndefined();
});

test('the master switch hides both chains', async ({ page }) => {
  await open(page);
  await page.getByRole('switch', { name: 'Keep agents working' }).click();
  await expect(claudeList(page)).toHaveCount(0);
  await expect(codexList(page)).toHaveCount(0);
});

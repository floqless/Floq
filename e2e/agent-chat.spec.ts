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

test('text in the conversation can be selected, and stays selected while the chat refreshes', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark');
  const text = log(page).locator('.chat-text').last();
  const box = (await text.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height - 6, { steps: 6 });
  const selected = () => page.evaluate(() => String(getSelection()));
  // While the button is still down the chat refreshes too.
  await page.waitForTimeout(6000);
  await page.mouse.up();
  const first = await selected();
  expect(first.length).toBeGreaterThan(5);
  await page.waitForTimeout(6000);
  expect(await selected()).toBe(first);
});

const calls = (page: Page) => page.evaluate(() => (window as unknown as { calls: unknown[] }).calls);

test('a sleeping agent is woken without a question, tried again while it still stops, and shown waking', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&fresh=1&asleep=1');
  await field(page).fill('boa');
  await page.keyboard.press('Enter');
  await expect(log(page).getByRole('status').filter({ hasText: 'Waking Infra builder' })).toBeVisible({ timeout: 1000 });
  await page.screenshot({ path: '.tmp/shots/waking.png' });
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect.poll(async () => (await calls(page)).slice(0, 5)).toEqual(['resume', 'resume', 'ready', '\u001b[200~', 'boa']);
  await expect(log(page).getByText('Waking Infra builder')).toHaveCount(0);
  await expect(field(page)).toHaveValue('');
});

test('an agent that cannot wake says why, and the message stays', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&fresh=1&asleep=1&refused=1');
  await field(page).fill('boa');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Not sent, your message is still in the field. Connect Claude first.');
  await expect(field(page)).toHaveValue('boa');
});

const picker = (page: Page) => page.getByRole('button', { name: /^Model: Claude Code · Opus 5\.6/ });

test('the model changes from the field, without a question', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&switch=1');
  await picker(page).click();
  await expect(page.getByRole('option', { name: /Opus 5\.6/ })).toHaveAttribute('aria-current', 'true');
  await page.screenshot({ path: '.tmp/shots/picker.png' });
  await page.getByRole('option', { name: /Haiku/ }).click();
  await expect.poll(async () => (await calls(page))[0]).toEqual(['switch', { provider: 'claude', model: 'haiku' }]);
});

test('another provider takes the chat along, after a question; a turn that runs is only cut off when the user says so', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&switch=1&busy=1');
  await picker(page).click();
  await page.getByRole('option', { name: 'Big Pickle' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Move this chat to OpenCode?' });
  await expect(ask).toContainText('It reads this whole chat first');
  await page.screenshot({ path: '.tmp/shots/move.png' });
  await ask.getByRole('button', { name: 'Move chat' }).click();
  await expect(ask).toContainText('is still working');
  await ask.getByRole('button', { name: 'Move chat' }).click();
  await expect.poll(async () => (await calls(page)).filter((c) => (c as unknown[])[0] === 'switch')).toEqual([['switch', { provider: 'opencode', model: 'opencode/big-pickle' }], ['switch', { provider: 'opencode', model: 'opencode/big-pickle', force: true }]]);
});

test('an older runtime offers other providers, and says why not other models', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&switch=1&old=1');
  await picker(page).click();
  await expect(page.getByText('Update the runtime to change the model inside a chat.')).toBeVisible();
  await expect(page.getByRole('option', { name: /Haiku/ })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Big Pickle' })).toBeVisible();
});

test('the field shows no halo while it has the focus', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark&fresh=1');
  await field(page).focus();
  await expect(page.locator('.composer')).toHaveCSS('box-shadow', 'none');
});

test('text shows the text cursor; what can be pressed keeps the hand', async ({ page }) => {
  await page.goto('/e2e/harness/agent-chat.html?theme=dark');
  const cursor = (selector: string) => log(page).locator(selector).first().evaluate((e) => getComputedStyle(e).cursor);
  const wanted = await page.evaluate(() => { const e = document.body.appendChild(document.createElement('textarea')); const c = getComputedStyle(e).cursor; e.remove(); return c; });
  expect(wanted).toContain('text');
  expect(await cursor('.chat-text')).toBe(wanted);
  expect(await cursor('.chat-text > *')).toBe(wanted);
  expect(await cursor('.chat-bubble')).toBe(wanted);
});

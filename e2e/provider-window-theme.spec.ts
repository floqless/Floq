import { expect, test, type Page } from '@playwright/test';

// Screenshots for review: PROVIDER_SHOTS=<dir> npx playwright test e2e/provider-window-theme.spec.ts
const SHOTS = process.env.PROVIDER_SHOTS ?? '.tmp/shots/provider-themes';
const base = 'https://runtime.provider-theme.test';
const user = { id: 'u1', name: 'Ari', email: 'ari@example.test' };
const PROVIDERS = ['claude', 'codex', 'opencode', 'antigravity', 'shell'] as const;
type Provider = (typeof PROVIDERS)[number];
const ACCENT: Record<Provider, { light: string; dark: string }> = {
  claude: { light: '#B4502C', dark: '#E08A6A' },
  codex: { light: '#0A7C61', dark: '#2FBF9A' },
  opencode: { light: '#7A3FC4', dark: '#B58AF0' },
  antigravity: { light: '#1765CC', dark: '#8AB4F8' },
  shell: { light: '#5F6673', dark: '#A1A1A6' },
};
const TITLE: Record<Provider, string> = { claude: 'Planner', codex: 'Builder', opencode: 'Researcher', antigravity: 'Designer', shell: 'Terminal' };

const ROLE: Record<string, { light: string; dark: string }> = {
  generalist: { light: '#52606D', dark: '#AEBBC8' },
  orchestrator: { light: '#6D28D9', dark: '#B7A1FB' },
  specifier: { light: '#4338CA', dark: '#A5B4FC' },
  planner: { light: '#855300', dark: '#EBC15C' },
  implementer: { light: '#0E6A8A', dark: '#5CCBEA' },
  reviewer: { light: '#B01E5A', dark: '#F595B8' },
  tester: { light: '#3D6B0F', dark: '#A3D468' },
  researcher: { light: '#7C4A2D', dark: '#D9AE8E' },
};
type Roles = Partial<Record<Provider, string>>;

async function open(page: Page, query: string, order: readonly Provider[] = PROVIDERS, roles: Roles = {}) {
  const sessions = order.map((provider) => ({ id: `a-${provider}`, provider, title: TITLE[provider], state: 'running', activity: 'idle', cwd: '/repo', projectId: null, worktreeId: null, branch: 'main', cols: 80, rows: 12, createdAt: '2026-12-01T00:00:00Z', startedAt: '2026-12-01T00:00:00Z', endedAt: null, exitCode: null, signal: null, pid: 1, seq: 0, bufferedBytes: 0, droppedBytes: 0, resumeCount: 0, role: roles[provider] ?? null, parentSessionId: roles[provider] && roles[provider] !== 'orchestrator' ? `a-${order[0]}` : null }));
  await page.addInitScript(({ user, base, sessions }) => {
    localStorage.setItem('floq.connection', JSON.stringify({ baseUrl: base, token: 't', user }));
    class Stream {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      readyState = 0;
      onopen: null | (() => void) = null;
      onmessage: null | ((e: { data: string }) => void) = null;
      onclose = null; onerror = null;
      constructor(url: string) {
        const session = sessions.find((s) => url.includes(`/${s.id}/`));
        if (!session) return;
        setTimeout(() => {
          this.readyState = 1; this.onopen?.();
          this.onmessage?.({ data: JSON.stringify({ type: 'hello', session: { ...session, seq: 1 } }) });
          this.onmessage?.({ data: JSON.stringify({ type: 'output', seq: 1, data: `${session.title} is ready\r\n\x1b[32m+ added\x1b[0m  \x1b[31m- removed\x1b[0m  \x1b[33mwarn\x1b[0m  \x1b[34mpath\x1b[0m\r\nhttps://example.test/docs\r\n> ` }) });
        }, 20);
      }
      close() {} send() {} addEventListener() {} removeEventListener() {}
    }
    (window as unknown as { WebSocket: unknown }).WebSocket = Stream;
  }, { user, base, sessions });
  await page.route(base + '/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let value: unknown = {};
    if (path === '/api/auth/get-session') value = { user };
    else if (path === '/v1/organizations') value = { organizations: [{ id: 'personal', name: 'Personal', slug: 'personal', role: 'owner', personal: true, members: [] }] };
    else if (path === '/v1/projects') value = { projects: [] };
    else if (path === '/v1/info') value = { server: { name: 'floq-runtime', providers: PROVIDERS, capabilities: ['session-provider-switch'] }, providers: PROVIDERS.map((id) => ({ id, available: true, models: id === 'codex' ? [{ id: 'gpt-test', label: 'Test model' }] : [] })) };
    else if (path === '/v1/providers/status') value = { claude: { connected: true }, codex: { connected: true } };
    else if (path === '/v1/providers/claude/accounts') value = { accounts: [{ slot: 'primary', label: 'Claude Team', plan: null, active: true, status: 'connected' }] };
    else if (path === '/v1/providers/codex/accounts') value = { accounts: [{ id: 'work', label: 'Work', state: 'connected', plan: 'Pro', expiresAt: null, detail: null }] };
    else if (path === '/v1/sessions') value = { sessions };
    else if (path.endsWith('/files')) value = { path: '', entries: [], truncated: false };
    else if (/\/v1\/sessions\/[^/]+\/provider$/.test(path) && request.method() === 'POST') {
      const target = sessions.find((s) => path.includes(s.id))!;
      target.provider = request.postDataJSON().provider;
      value = { session: target };
    }
    await route.fulfill({ status: 200, json: value });
  });
  await page.setViewportSize({ width: 1180, height: 660 });
  await page.goto(`/e2e/harness/provider-theme.html?${query}`);
}

const cssVar = (page: Page, selector: string, name = '--provider-accent') =>
  page.locator(selector).first().evaluate((el, name) => getComputedStyle(el).getPropertyValue(name).trim().toUpperCase(), name);

/** `rgb(...)` of a hex, as getComputedStyle reports colours. */
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

const xtermTheme = (page: Page, rootProvider: Provider) => page.evaluate((provider) => {
  const terms = (window as unknown as { __terms: { element?: HTMLElement; options: { theme: Record<string, string> } }[] }).__terms;
  return terms.find((t) => t.element?.isConnected && t.element.closest(`[data-provider="${provider}"]`))?.options.theme ?? null;
}, rootProvider);

function contrast(a: number[], b: number[]) {
  const l = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [l(a), l(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('accents are readable as text on the card and on the header tint', () => {
  const card = { light: [255, 255, 255], dark: [28, 28, 30] };
  for (const provider of PROVIDERS) for (const mode of ['light', 'dark'] as const) {
    const accent = [1, 3, 5].map((i) => parseInt(ACCENT[provider][mode].slice(i, i + 2), 16));
    const tinted = card[mode].map((v, i) => v * 0.91 + accent[i] * 0.09);
    expect(contrast(accent, card[mode]), `${provider} ${mode} on card`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(accent, tinted), `${provider} ${mode} on tint`).toBeGreaterThanOrEqual(4.5);
  }
});

for (const mode of ['light', 'dark'] as const) {
  test(`canvas cards carry their provider accent (${mode})`, async ({ page }) => {
    await open(page, `view=cards&mode=${mode}`);
    await expect(page.locator('.canvas-node-wrap')).toHaveCount(5);
    for (const provider of PROVIDERS) {
      const wrap = `.canvas-node-wrap[data-provider="${provider}"]`;
      expect(await cssVar(page, wrap)).toBe(ACCENT[provider][mode]);
      expect(await page.evaluate(async (p) => (await import(/* @vite-ignore */ '/src/lib/provider-theme.ts' as string)).PROVIDER_THEMES[p], provider)).toMatchObject({ [mode]: { accent: ACCENT[provider][mode] } });
      await expect(page.locator(`${wrap} [data-testid="provider-mark"]`)).toBeVisible();
      await expect(page.locator(`${wrap} .provider-header`)).toHaveCSS('background-image', new RegExp('gradient'));
      await expect.poll(async () => (await xtermTheme(page, provider))?.selectionBackground).toContain(rgb(ACCENT[provider][mode]).slice(4, -1).replaceAll(' ', ''));
    }
    // Selected card: full accent. Unselected: the muted mix, not the plain card border.
    await expect(page.locator('[data-provider="codex"] > .canvas-agent-card-material')).toHaveCSS('border-top-color', rgb(ACCENT.codex[mode]));
    const borders = await page.locator('.canvas-agent-card-material').evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopColor));
    expect(new Set(borders).size).toBe(5);
    await page.mouse.move(1179, 659);
    for (const provider of PROVIDERS) await page.locator(`.canvas-node-wrap[data-provider="${provider}"]`).screenshot({ path: `${SHOTS}/card-${provider}-${mode}.png` });
    await page.screenshot({ path: `${SHOTS}/canvas-all-${mode}.png` });
  });

  for (const provider of PROVIDERS) {
    const order = [provider, ...PROVIDERS.filter((p) => p !== provider)];

    test(`terminal dialog is themed for ${provider} (${mode})`, async ({ page }) => {
      await open(page, `view=dialog&mode=${mode}`, order);
      const dialog = page.getByRole('dialog');
      await expect(dialog).toHaveAttribute('data-provider', provider);
      expect(await cssVar(page, '[role="dialog"]')).toBe(ACCENT[provider][mode]);
      await expect(dialog.locator('.terminal-dialog-toolbar')).toHaveCSS('background-image', new RegExp('gradient'));
      await expect.poll(async () => (await xtermTheme(page, provider))?.cursor).toBe(ACCENT[provider][mode]);
      await expect(dialog.locator('.xterm-rows')).toContainText('is ready');
      await page.screenshot({ path: `${SHOTS}/dialog-${provider}-${mode}.png` });
    });

    test(`session view and project panel are themed for ${provider} (${mode})`, async ({ page }) => {
      await open(page, `view=session&mode=${mode}`, order);
      const header = page.getByTestId('right-sidebar-header');
      await expect(header).toHaveAttribute('data-provider', provider);
      expect(await cssVar(page, '[data-testid="right-sidebar-header"]')).toBe(ACCENT[provider][mode]);
      await expect(page.locator(`.provider-view[data-provider="${provider}"]:visible`)).toHaveCount(1);
      await expect(page.getByTestId('titlebar').locator('.provider-header')).toHaveAttribute('data-provider', provider);
      await expect.poll(async () => (await xtermTheme(page, provider))?.cursor).toBe(ACCENT[provider][mode]);
      await expect(page.locator('.provider-view:visible .xterm-rows')).toContainText('is ready');
      await page.screenshot({ path: `${SHOTS}/session-${provider}-${mode}.png` });
    });
  }
}

test('role colours are readable as text on the card and on their tint, and match the map', async ({ page }) => {
  await open(page, 'view=cards');
  expect(await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/role-icons.tsx' as string)).ROLE_COLORS)).toEqual(ROLE);
  const card = { light: [255, 255, 255], dark: [28, 28, 30] };
  for (const [role, colors] of Object.entries(ROLE)) for (const mode of ['light', 'dark'] as const) {
    const color = [1, 3, 5].map((i) => parseInt(colors[mode].slice(i, i + 2), 16));
    expect(contrast(color, card[mode]), `${role} ${mode} on card`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color, card[mode].map((v, i) => v * 0.9 + color[i] * 0.1)), `${role} ${mode} on tint`).toBeGreaterThanOrEqual(4.5);
  }
});

const COMBOS: Roles = { claude: 'orchestrator', codex: 'implementer', opencode: 'reviewer', antigravity: 'planner' };

for (const mode of ['light', 'dark'] as const) {
  test(`cards show provider on the border and role on the header (${mode})`, async ({ page }) => {
    await open(page, `view=cards&mode=${mode}`, PROVIDERS, COMBOS);
    for (const [provider, role] of Object.entries(COMBOS) as [Provider, string][]) {
      const wrap = page.locator(`.canvas-node-wrap[data-provider="${provider}"]`);
      await expect(wrap).toHaveAttribute('data-role', role);
      await expect(wrap.locator('.provider-header')).toHaveCSS('background-image', new RegExp(rgb(ROLE[role][mode]).replace(/[()]/g, '\\$&')));
      await expect(wrap.locator('.role-chip')).toHaveCSS('color', rgb(ROLE[role][mode]));
      expect(await cssVar(page, `.canvas-node-wrap[data-provider="${provider}"]`)).toBe(ACCENT[provider][mode]);
    }
    await expect(page.locator('.canvas-node-wrap[data-provider="codex"] > .canvas-agent-card-material')).toHaveCSS('border-top-color', rgb(ACCENT.codex[mode]));
    // No "Subagent" badge; the parent stays in the card's accessible name and the chip tooltip.
    await expect(page.locator('.react-flow').getByText('Subagent', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Builder, Running, Subagent of Planner' })).toBeVisible();
    await expect(page.locator('[data-provider="codex"] [data-testid="role-chip"]')).toHaveAttribute('title', 'Implementer · Subagent of Planner');
    // No role: the header keeps the provider colour.
    await expect(page.locator('.canvas-node-wrap[data-provider="shell"] .provider-header')).toHaveCSS('background-image', new RegExp(rgb(ACCENT.shell[mode]).replace(/[()]/g, '\\$&')));
    await page.screenshot({ path: `${SHOTS}/roles-canvas-${mode}.png` });
  });

  for (const [provider, role] of [['claude', 'orchestrator'], ['codex', 'tester'], ['antigravity', 'researcher']] as [Provider, string][]) {
    test(`dialog and session view combine ${provider} and ${role} (${mode})`, async ({ page }) => {
      const order = [provider, ...PROVIDERS.filter((p) => p !== provider)];
      await open(page, `view=dialog&mode=${mode}`, order, { [provider]: role });
      const dialog = page.getByRole('dialog');
      await expect(dialog).toHaveAttribute('data-role', role);
      await expect(dialog.locator('.role-chip')).toHaveCSS('color', rgb(ROLE[role][mode]));
      await expect(dialog.locator('.xterm-rows')).toContainText('is ready');
      await expect.poll(async () => (await xtermTheme(page, provider))?.cursor).toBe(ACCENT[provider][mode]);
      await page.screenshot({ path: `${SHOTS}/roles-dialog-${provider}-${role}-${mode}.png` });
      await open(page, `view=session&mode=${mode}`, order, { [provider]: role });
      await expect(page.getByTestId('right-sidebar-header').locator('.role-chip')).toHaveCSS('color', rgb(ROLE[role][mode]));
      await expect(page.locator('.provider-view:visible .xterm-rows')).toContainText('is ready');
      await page.screenshot({ path: `${SHOTS}/roles-session-${provider}-${role}-${mode}.png` });
    });
  }
}

test('a role change re-colours a live window at once', async ({ page }) => {
  await open(page, 'view=session&mode=dark');
  const header = page.getByTestId('right-sidebar-header');
  await expect(header).toHaveAttribute('data-provider', 'claude');
  await expect(header).not.toHaveAttribute('data-role');
  const strip = () => page.locator('.provider-view:visible').evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
  for (const role of ['reviewer', 'planner', null]) {
    await page.evaluate((role) => (window as unknown as { __setRole: (id: string, role: string | null) => void }).__setRole('a-claude', role), role);
    await expect.poll(strip).toBe(rgb(role ? ROLE[role].dark : ACCENT.claude.dark));
  }
});

test('hovered terminal links take the accent', async ({ page }) => {
  await open(page, 'view=dialog&mode=dark');
  const link = page.getByRole('dialog').locator('.xterm-rows > div', { hasText: 'https://example.test/docs' }).locator('span').first();
  // xterm's screen overlays the rows, so move the mouse to the cell instead of locator.hover().
  await expect(page.getByRole('dialog').locator('.xterm-rows')).toContainText('example.test');
  await expect.poll(async () => {
    const box = (await link.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + box.height / 2);
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    return link.evaluate((el) => (el as HTMLElement).style.textDecoration);
  }).toContain('underline');
  await expect(link).toHaveCSS('text-decoration-line', 'underline');
  await expect(link).toHaveCSS('color', rgb(ACCENT.claude.dark));
});

test('switching a live agent to another provider re-themes its window at once', async ({ page }) => {
  await open(page, 'view=session&mode=dark');
  await expect.poll(async () => (await xtermTheme(page, 'claude'))?.cursor).toBe(ACCENT.claude.dark);
  await page.getByRole('button', { name: 'Switch provider for Planner' }).click();
  const dialog = page.getByRole('dialog', { name: 'Switch provider' });
  await dialog.getByRole('button', { name: /Codex.*Ready/ }).click();
  await dialog.getByRole('combobox', { name: 'Codex account' }).click();
  await page.getByRole('option', { name: 'Work · Pro' }).click();
  await dialog.getByRole('button', { name: 'Switch and restart' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('right-sidebar-header')).toHaveAttribute('data-provider', 'codex');
  expect(await cssVar(page, '.provider-view:visible')).toBe(ACCENT.codex.dark);
  expect(await cssVar(page, '[data-testid="right-sidebar-header"]')).toBe(ACCENT.codex.dark);
  await expect.poll(async () => (await xtermTheme(page, 'codex'))?.cursor).toBe(ACCENT.codex.dark);
});

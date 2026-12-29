import { expect, test, type Page } from '@playwright/test';
import { buildGraph } from '../src/lib/memory-graph';
import type { Memory } from '../src/lib/runtime/types';
import { makeMemories } from './harness/fixture';

// The Memories page in the app itself, over a synthetic runtime with three projects.
const now = new Date().toISOString();
const project = (id: string, name: string) => ({ id, name, cwd: `/${id}`, organizationId: 'org', createdAt: now, updatedAt: now, workspaces: [{ id: `w-${id}`, projectId: id, cwd: `/${id}`, name: 'main', kind: 'main', branch: 'main', createdAt: now }] });
const PROJECTS = [project('p1', 'Storefront'), project('p2', 'Mobile app'), project('p3', 'Billing')];
const ORG = { id: 'org', name: 'Studio', slug: 'studio', role: 'owner', createdAt: now };
/** Topics stay in one project; every 17th belongs to all of them. */
const MEMORIES = makeMemories(64).map((m, i): Memory => ({ ...m, projectId: m.scope === 'user' ? null : `p${((i % 8) % 3) + 1}`, updatedAt: new Date(Date.now() - i * 5e6).toISOString() }));
const LIVE = MEMORIES.filter((m) => !m.invalidatedAt);
const of = (id: string) => LIVE.filter((m) => m.projectId === id || m.scope === 'user');

async function open(page: Page, { theme = 'dark', width = 1280, state = 'ok' as 'ok' | 'empty' | 'off' | 'one-fails' | 'no-projects' } = {}) {
  await page.setViewportSize({ width, height: 800 });
  const projects = state === 'no-projects' ? [] : PROJECTS;
  await page.addInitScript(([org, projects, theme]) => {
    localStorage.setItem('theme', theme as string);
    localStorage.setItem('floq.connection', JSON.stringify({ baseUrl: 'http://synthetic-runtime.invalid', token: 't', user: { id: 'u1', email: 'a@example.invalid', name: 'Avery' } }));
    const key = 'floq.startup.v1:http://synthetic-runtime.invalid|u1|';
    localStorage.setItem(`${key}orgs`, JSON.stringify([org])); localStorage.setItem(`${key}projects:org`, JSON.stringify(projects)); localStorage.setItem(`${key}sessions:org`, '[]');
  }, [ORG, projects, theme] as const);
  const created: { project: string; body: Record<string, unknown> }[] = [];
  await page.route('http://synthetic-runtime.invalid/**', (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (body: unknown, status = 200) => route.fulfill({ status, headers, json: body });
    if (request.method() === 'OPTIONS') return route.fulfill({ headers });
    if (path === '/v1/projects') return json({ projects });
    if (path === '/v1/sessions') return json({ sessions: [] });
    if (path === '/v1/organizations') return json({ organizations: [ORG], activeOrganizationId: 'org' });
    if (path === '/v1/memory/status') return json(state === 'off' ? { enabled: false, redis: false, embeddings: 'off', ready: false, vectors: false } : { enabled: true, redis: true, backend: 'dragonfly', embeddings: 'local', ready: true, vectors: true });
    if (path.endsWith('/events')) return json({ events: [] });
    const [, id, graph] = /^\/v1\/projects\/(\w+)\/memories(\/graph)?$/.exec(path) ?? [];
    if (!id) return route.abort();
    if (state === 'off') return json({ error: { code: 'memory_disabled', message: 'Memory is disabled' } }, 503);
    if (state === 'one-fails' && id === 'p2') return json({ error: { code: 'internal', message: 'No' } }, 500);
    if (request.method() === 'POST') { created.push({ project: id, body: request.postDataJSON() }); return json({ id: 'new', action: 'added' }, 201); }
    const list = state === 'empty' ? [] : of(id), q = url.searchParams.get('q')?.toLowerCase();
    if (graph) return json(buildGraph(list.map((m) => ({ id: m.id, title: m.title, text: m.text, supersededBy: m.supersededBy })), { k: 3, min: 0.2 }));
    return json({ memories: q ? list.filter((m) => m.title.toLowerCase().includes(q)).map((m) => ({ ...m, score: 1 })) : list, mode: 'hybrid' });
  });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('button', { name: 'Memories' }).click();
  return created;
}
const graph = (page: Page, expr: string) => page.evaluate((s) => new Function('g', `return ${s}`)((document.querySelector('canvas.memgraph') as unknown as { __memgraph: unknown }).__memgraph), expr);
const settle = async (page: Page) => { await expect(page.getByTestId('graph-canvas')).toBeVisible(); await expect.poll(() => graph(page, 'g.ids().length')).toBeGreaterThan(0); await graph(page, 'g.settleNow()'); await page.waitForTimeout(500); };

for (const theme of ['dark', 'light']) test(`the map holds every project in its own area (${theme})`, async ({ page }) => {
  await open(page, { theme });
  await settle(page);
  // One of all projects is there once, though each project returns it.
  expect((await graph(page, 'g.ids()') as string[]).sort()).toEqual(LIVE.map((m) => m.id).sort());
  expect((await graph(page, 'g.hulls()') as { label: string }[]).map((h) => h.label).sort()).toEqual(['All projects', 'Billing', 'Mobile app', 'Storefront']);
  await page.screenshot({ path: `.tmp/shots/memories-projects-${theme}.png` });
  await page.getByTestId('group-topic').click();
  await settle(page);
  await page.screenshot({ path: `.tmp/shots/memories-topics-${theme}.png` });
  // Search goes from one to the next and opens it.
  const search = page.getByRole('textbox', { name: 'Search memories' });
  await search.fill('postgres');
  const found = LIVE.filter((m) => m.title.toLowerCase().includes('postgres')).length;
  expect(found).toBeGreaterThan(1);
  await expect(page.getByText(`${found} found`)).toBeVisible();
  await search.press('Enter');
  await expect(page.getByText(`1 of ${found}`)).toBeVisible();
  await expect(page.getByTestId('memory-detail')).toContainText('Database');
  await search.press('Enter');
  await expect(page.getByText(`2 of ${found}`)).toBeVisible();
  await search.press('Shift+Enter');
  await expect(page.getByText(`1 of ${found}`)).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await page.getByRole('radio', { name: '1 link' }).click();
  const lit = await graph(page, 'g.ids().filter((i) => g.node(i).target === 1).length') as number;
  expect(lit).toBeGreaterThan(1); expect(lit).toBeLessThan(LIVE.length / 2);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `.tmp/shots/memories-open-${theme}.png` });
  await page.getByRole('button', { name: 'Close detail' }).click();
  // One project, as a list.
  await page.getByRole('combobox', { name: 'Project' }).click();
  await page.getByRole('option', { name: 'Mobile app' }).click();
  await expect.poll(() => graph(page, 'g.ids().length')).toBe(of('p2').length);
  await page.getByTestId('view-list').click();
  await expect(page.getByTestId('memory-list').locator('li')).toHaveCount(of('p2').length);
  await page.getByRole('combobox', { name: 'Project' }).click();
  await page.getByRole('option', { name: 'All projects' }).click();
  await expect(page.getByTestId('memory-list')).toContainText('Storefront');
  await page.screenshot({ path: `.tmp/shots/memories-list-${theme}.png` });
});

test('a new memory goes to the chosen project', async ({ page }) => {
  const created = await open(page);
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('textbox', { name: 'Memory text' }).fill('Prices are stored in cents.');
  await page.getByRole('combobox', { name: 'Scope' }).click();
  await page.getByRole('option', { name: 'Billing' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(() => created.map((c) => [c.project, c.body.scope, c.body.text])).toEqual([['p3', 'project', 'Prices are stored in cents.']]);
});

test('empty, off, partly read and no projects each say what is going on', async ({ browser }) => {
  for (const [state, text] of [['empty', 'No memories to map yet'], ['off', 'Memory is disabled'], ['one-fails', 'The memories of 1 project could not be read.'], ['no-projects', 'Add a project, and it shows up here.']] as const) {
    const page = await browser.newPage();
    await open(page, { state });
    await expect(page.getByText(text)).toBeVisible();
    await page.screenshot({ path: `.tmp/shots/memories-${state}.png` });
    await page.close();
  }
});

test('a narrow window puts the open memory over the map', async ({ page }) => {
  await open(page, { width: 820 });
  await settle(page);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
  await page.screenshot({ path: '.tmp/shots/memories-820.png' });
  await page.getByTestId('view-list').click();
  await page.getByTestId('memory-list').locator('li').first().click();
  const [side, list] = await Promise.all([page.getByTestId('memory-side').boundingBox(), page.getByTestId('memory-list').boundingBox()]);
  expect(side!.width).toBeGreaterThan(list!.width - 1);
  await page.screenshot({ path: '.tmp/shots/memories-820-open.png' });
});

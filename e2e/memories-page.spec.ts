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
/** Enough of them for the globe to be one. */
const MANY = makeMemories(420).filter((m) => !m.invalidatedAt).map((m, i): Memory => ({ ...m, projectId: m.scope === 'user' ? null : `p${((i % 8) % 3) + 1}` }));
const of = (id: string, all = LIVE) => all.filter((m) => m.projectId === id || m.scope === 'user');

async function open(page: Page, { theme = 'dark', width = 1280, many = false, state = 'ok' as 'ok' | 'empty' | 'off' | 'one-fails' | 'no-projects' } = {}) {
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
    const list = state === 'empty' ? [] : of(id, many ? MANY : LIVE), q = url.searchParams.get('q')?.toLowerCase();
    if (graph) return json(buildGraph(list.map((m) => ({ id: m.id, title: m.title, text: m.text, supersededBy: m.supersededBy })), { k: 3, min: 0.2 }));
    return json({ memories: q ? list.filter((m) => m.title.toLowerCase().includes(q)).map((m) => ({ ...m, score: 1 })) : list, mode: 'hybrid' });
  });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('button', { name: 'Memories' }).click();
  return created;
}
const graph = (page: Page, expr: string) => page.evaluate((s) => {
  const canvas = document.querySelector('canvas.memgraph') as unknown as { __memgraph: unknown } | null; // away while another project loads
  return canvas && new Function('g', `return ${s}`)(canvas.__memgraph);
}, expr);
/** How the areas are made is chosen in the options of the map. */
const pick = async (page: Page, id: string) => {
  const options = page.getByTestId('link-options');
  if ((await options.getAttribute('data-state')) !== 'open') await options.click();
  await page.getByTestId(id).click();
  await options.click();
  await expect(options).toHaveAttribute('data-state', 'closed');
};
const settle = async (page: Page) => { await expect(page.getByTestId('graph-canvas')).toBeVisible(); await expect.poll(() => graph(page, 'g.ids().length')).toBeGreaterThan(0); await graph(page, 'g.settleNow()'); await page.waitForTimeout(500); };

for (const theme of ['dark', 'light']) test(`the map holds every project in its own area (${theme})`, async ({ page }) => {
  test.slow(); // the first page of a run also waits for the dev server
  await open(page, { theme });
  await settle(page);
  // One of all projects is there once, though each project returns it.
  expect((await graph(page, 'g.ids()') as string[]).sort()).toEqual(LIVE.map((m) => m.id).sort());
  expect((await graph(page, 'g.hulls()') as { label: string }[]).map((h) => h.label).sort()).toEqual(['All projects', 'Billing', 'Mobile app', 'Storefront']);
  await page.screenshot({ path: `.tmp/shots/memories-projects-${theme}.png` });
  await pick(page, 'group-topic');
  await settle(page);
  await page.screenshot({ path: `.tmp/shots/memories-topics-${theme}.png` });
  // Search goes from one to the next and opens it.
  const search = page.getByRole('textbox', { name: 'Search memories' });
  await search.fill('postgres');
  const found = LIVE.filter((m) => m.title.toLowerCase().includes('postgres')).length;
  expect(found).toBeGreaterThan(1);
  await expect(page.getByText(`${found} found`)).toBeVisible();
  await expect(page.getByTestId('memory-found').getByRole('button')).toHaveCount(Math.min(found, 8));
  await page.waitForTimeout(500);
  await page.screenshot({ path: `.tmp/shots/memories-search-${theme}.png` });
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
  // The areas of the map as folders: the first is open, each opens and folds, and a memory opens from it.
  await page.getByTestId('view-folder').click();
  const folder = (name: string) => page.getByTestId('memory-folders').getByRole('button', { name: new RegExp(`^${name}`), expanded: false });
  await folder('Billing').click();
  await page.getByRole('list', { name: 'Billing' }).getByRole('button').first().click();
  await expect(page.getByTestId('memory-detail')).toBeVisible();
  await page.screenshot({ path: `.tmp/shots/memories-folders-${theme}.png` });
});

test('the middle of an area moves, lights and shows all of it', async ({ page }) => {
  await open(page);
  await settle(page);
  const at = async (id: string) => await graph(page, `(() => { const n = g.node(${JSON.stringify(id)}), r = g.rect(); return { x: r.left + n.x, y: r.top + n.y }; })()`) as { x: number; y: number };
  const world = (id: string) => graph(page, `g.node(${JSON.stringify(id)}).world`) as Promise<{ x: number; y: number }>;
  const hub = 'h:project:Billing', member = LIVE.find((m) => m.projectId === 'p3' && m.scope !== 'user')!.id;
  expect(await graph(page, 'g.hubs().length')).toBe(4);
  const start = await at(hub);
  await page.mouse.move(start.x, start.y);
  // Its members and what they are linked to stay lit, the rest fades; the tooltip says what a click does.
  await expect.poll(() => graph(page, `g.node(${JSON.stringify(member)}).target`)).toBe(1);
  expect(await graph(page, 'g.ids().filter((i) => g.node(i).target < 1).length')).toBeGreaterThan(10);
  await expect(page.getByRole('tooltip')).toContainText('13 memories');
  await page.waitForTimeout(500);
  await page.screenshot({ path: '.tmp/shots/memories-hover-dark.png' });
  const before = [await world(hub), await world(member)];
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y + 30, { steps: 4 });
  await page.mouse.move(start.x + 90, start.y + 60, { steps: 4 });
  const after = [await world(hub), await world(member)];
  await page.mouse.up();
  expect(after[0]!.x - before[0]!.x).toBeGreaterThan(20);
  expect(after[1]!.x - before[1]!.x).toBeGreaterThan(20);
  await expect(page.getByTestId('memory-detail')).toHaveCount(0);
  // The list of areas goes to one of them.
  await settle(page);
  const zoom = (await graph(page, 'g.view()') as { k: number }).k;
  await page.getByTestId('graph-legend').getByRole('button', { name: /Billing/ }).click();
  await expect.poll(async () => (await graph(page, 'g.view()') as { k: number }).k).toBeGreaterThan(zoom * 1.1);
  await page.waitForTimeout(700);
  await page.screenshot({ path: '.tmp/shots/memories-area-dark.png' });
  // A click on nothing closes what is open and shows all of it again.
  const m = await at(member);
  await page.mouse.click(m.x, m.y);
  await expect(page.getByTestId('memory-detail')).toBeVisible();
  await page.waitForTimeout(600);
  const free = await graph(page, `(() => { const r = g.rect(), all = [...g.ids(), ...g.hubs()].map((i) => g.node(i)); for (let y = 90; y < r.height - 260; y += 20) for (let x = 20; x < r.width - 80; x += 20) if (all.every((n) => Math.hypot(n.x - x, n.y - y) > n.r + 30)) return { x: r.left + x, y: r.top + y }; })()`) as { x: number; y: number };
  await page.mouse.click(free.x, free.y);
  await expect(page.getByTestId('memory-detail')).toHaveCount(0);
  await expect.poll(async () => (await graph(page, 'g.view()') as { k: number }).k).toBeLessThan(zoom * 1.1);
  // Without areas the colours are those of the types.
  await page.getByRole('switch', { name: 'Areas' }).click();
  await expect.poll(() => graph(page, 'g.hubs().length')).toBe(0);
  await expect(page.getByTestId('graph-legend')).toContainText('Decision');
  await page.getByTestId('link-options').click();
  await settle(page);
  await page.screenshot({ path: '.tmp/shots/memories-options-dark.png' });
});

for (const theme of ['dark', 'light']) test(`the globe is a sphere one can turn (${theme})`, async ({ page }) => {
  await open(page, { theme, many: true });
  await page.getByTestId('view-globe').click();
  await settle(page);
  const front = () => graph(page, 'g.globe().now.map((v) => v[2])') as Promise<number[]>;
  const z = await front();
  expect(z).toHaveLength(MANY.length);
  const near = z.filter((v) => v > 0).length / z.length;
  expect(near).toBeGreaterThan(0.35); expect(near).toBeLessThan(0.65);
  // No link goes round: fewer links than memories.
  expect(await graph(page, 'g.edges().filter((e) => !e.sup).length')).toBeLessThan(MANY.length);
  await page.mouse.move(700, 20);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `.tmp/shots/memories-globe-${theme}.png` });
  await page.getByTestId('graph-legend').getByRole('button', { name: /Billing/ }).hover();
  await expect.poll(() => graph(page, 'g.ids().filter((i) => g.node(i).target === 1).length')).toBe(MANY.filter((m) => m.projectId === 'p3').length);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `.tmp/shots/memories-globe-area-${theme}.png` });

  // Taken hold of in the middle and pulled to the right: the front goes right, and what was behind comes round.
  const mid = await graph(page, '(() => { const r = g.rect(), v = g.view(); return { x: r.left + v.tx, y: r.top + v.ty }; })()') as { x: number; y: number };
  const lead = await graph(page, '(() => { const n = g.globe().now; return n.indexOf(n.reduce((a, b) => (b[2] > a[2] ? b : a))); })()') as number;
  const across = () => graph(page, `g.globe().now[${lead}][0]`) as Promise<number>;
  const x0 = await across();
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.down();
  await page.mouse.move(mid.x + 60, mid.y, { steps: 4 });
  await page.mouse.move(mid.x + 160, mid.y, { steps: 6 });
  await page.waitForTimeout(150); // held still: it does not run on
  await page.mouse.up();
  expect(await across()).toBeGreaterThan(x0 + 0.3);
  await expect(page.getByTestId('memory-detail')).toHaveCount(0);
  const held = await across();
  await page.waitForTimeout(200);
  expect(await across()).toBeCloseTo(held, 5);
  await page.mouse.move(700, 20);
  await page.waitForTimeout(200);
  await page.screenshot({ path: `.tmp/shots/memories-globe-turned-${theme}.png` });

  // By key, and only so far.
  await page.locator('canvas').focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(across).toBeLessThan(held - 0.1);
  await expect.poll(() => graph(page, 'g.running()')).toBe(false);

  // Only the side one sees answers the pointer; a memory from behind comes to the front when found by name.
  const id = await graph(page, '(() => { const n = g.globe().now; return g.ids()[n.indexOf(n.reduce((a, b) => (b[2] > a[2] ? b : a)))]; })()') as string;
  const at = await graph(page, `(() => { const n = g.node(${JSON.stringify(id)}), r = g.rect(); return { x: r.left + n.x, y: r.top + n.y }; })()`) as { x: number; y: number };
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('memory-detail')).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `.tmp/shots/memories-globe-open-${theme}.png` });
  const order = await graph(page, '(() => { const n = g.globe().now; return g.ids().map((id, i) => ({ id, i, z: n[i][2] })).sort((a, b) => a.z - b.z); })()') as { id: string; i: number; z: number }[];
  const alone = (title: string) => MANY.filter((m) => `${m.title} ${m.text}`.includes(title)).length === 1;
  const back = order.find(({ id }) => { const title = MANY.find((m) => m.id === id)!.title; return !!title && alone(title); })!;
  expect(back.z).toBeLessThan(-0.5);
  const title = MANY.find((m) => m.id === back.id)!.title!;
  await page.getByPlaceholder('Search').first().fill(title);
  await page.getByTestId('memory-found').getByRole('button', { name: title }).first().click();
  await expect.poll(async () => (await front())[back.i]).toBeGreaterThan(0.9);
  const cost = await graph(page, 'g.stats()') as { medianMs: number; p95Ms: number };
  console.log('PERF-GLOBE', JSON.stringify(cost));
  expect(cost.medianMs).toBeLessThan(16);
});

test('the globe with few memories, zoomed, and without motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await page.getByTestId('view-globe').click();
  await settle(page);
  expect(await graph(page, 'g.running()')).toBe(false);
  await page.mouse.move(700, 20);
  await page.waitForTimeout(300);
  await page.screenshot({ path: '.tmp/shots/memories-globe-few.png' });
  expect(await graph(page, 'g.labels().length')).toBe(0);
  const before = await graph(page, 'g.positionsKey()');
  await page.locator('canvas').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => graph(page, 'g.positionsKey()')).not.toBe(before);
  expect(await graph(page, 'g.running()')).toBe(false);
  // Zooming goes straight in, and the names come.
  for (let i = 0; i < 3; i++) await page.getByLabel('Zoom in').click();
  await expect.poll(() => graph(page, 'g.labels().length')).toBeGreaterThan(2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: '.tmp/shots/memories-globe-near.png' });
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
  test.slow(); // opens the whole app four times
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

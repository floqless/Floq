import { expect, test, type Page } from '@playwright/test';

// The app itself over a synthetic runtime: one project with a main agent and its helper.
const now = new Date().toISOString();
const agent = (id: string, title: string, parentSessionId: string | null) => ({ id, provider: 'claude', title, state: 'sleeping', cwd: '/w', projectCwd: '/w', projectId: 'p1', worktreeId: null, branch: 'main', cols: 80, rows: 24, createdAt: now, startedAt: now, endedAt: null, exitCode: null, signal: null, pid: null, seq: 0, bufferedBytes: 0, droppedBytes: 0, resumeCount: 0, sleepReason: null, activity: 'idle', role: null, parentSessionId });
const SESSIONS = [agent('s-helper', 'Helper', 's-main'), agent('s-main', 'Main agent', null)];
const PROJECT = { id: 'p1', name: 'Storefront', cwd: '/w', organizationId: 'org', createdAt: now, updatedAt: now, workspaces: [{ id: 'w1', projectId: 'p1', cwd: '/w', name: 'main', kind: 'main', branch: 'main', createdAt: now }] };
const ORG = { id: 'org', name: 'Studio', slug: 'studio', role: 'owner', createdAt: now };

async function open(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(([org, project, sessions]) => {
    localStorage.setItem('floq.connection', JSON.stringify({ baseUrl: 'http://synthetic-runtime.invalid', token: 't', user: { id: 'u1', email: 'a@example.invalid', name: 'Avery' } }));
    const key = 'floq.startup.v1:http://synthetic-runtime.invalid|u1|';
    localStorage.setItem(`${key}orgs`, JSON.stringify([org])); localStorage.setItem(`${key}projects:org`, JSON.stringify([project])); localStorage.setItem(`${key}sessions:org`, JSON.stringify(sessions));
  }, [ORG, PROJECT, SESSIONS] as const);
  await page.route('http://synthetic-runtime.invalid/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = path === '/v1/projects' ? { projects: [PROJECT] } : path === '/v1/sessions' ? { sessions: SESSIONS } : path === '/v1/organizations' ? { organizations: [ORG], activeOrganizationId: 'org' }
      : path.endsWith('/transcript') ? { state: 'none', status: 'idle', stamp: null, entries: [], cut: false } : path.endsWith('/messages') ? { provider: 'claude', messages: [] } : null;
    return body ? route.fulfill({ json: body, headers: { 'access-control-allow-origin': '*' } }) : route.abort();
  });
  await page.goto('/');
}

test('chat and canvas are two views of a project, and it opens in the one used last', async ({ page }) => {
  await open(page);
  const views = page.getByRole('group', { name: 'View of the project' });
  const project = page.locator('[data-slot=sidebar-inner]').getByText('Storefront', { exact: true });
  await project.click();
  await expect(views.getByRole('button', { name: 'Canvas' })).toHaveAttribute('aria-pressed', 'true');
  await views.getByRole('button', { name: 'Chat' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'chat');
  // The main agent, not its helper; another one is a menu away.
  await page.getByRole('button', { name: /^Agent: Main agent/ }).click();
  await page.getByRole('menuitemradio', { name: /Helper/ }).click();
  await expect(page.getByRole('button', { name: /^Agent: Helper/ })).toBeVisible();
  await page.locator('.app-rail').getByRole('button', { name: /^Home/ }).click();
  await expect(views).toHaveCount(0);
  await project.click();
  await expect(page.getByRole('button', { name: /^Agent: Helper/ })).toBeVisible();
  await views.getByRole('button', { name: 'Canvas' }).click();
  await expect(page.locator('main')).toHaveAttribute('data-workspace-view', 'canvas');
});

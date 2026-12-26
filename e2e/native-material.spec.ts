import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1200, height: 800 } });

const DIALOGS = ['settings', 'app', 'plain', 'terminal', 'sheet', 'popover', 'menu'];
/** Lowest acceptable alpha (of 255) for a surface that must not show the desktop: 95%. */
const SOLID_ENOUGH = 242;

// Chromium reads the host's transparency setting (Windows "Transparency effects" off reports reduced transparency),
// which would make Acrylic solid before any test starts. Pin it; the reduced-transparency test overrides it.
async function transparency(page: Page, value: 'reduce' | 'no-preference') {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value }] });
}
test.beforeEach(({ page }) => transparency(page, 'no-preference'));

/** Open the harness with a mocked Tauri bridge. window.__active is what Windows reports for "Floq is the foreground window". */
async function open(page: Page, material: 'acrylic' | 'mica' | 'vibrancy', dialog?: string, active = true) {
  await page.addInitScript(({ material, active }) => {
    const w = window as any;
    const callbacks = new Map<number, (e: unknown) => void>();
    const listeners: { event: string; handler: number }[] = [];
    let id = 0;
    w.isTauri = true;
    w.__active = active;
    w.__emit = (event: string) => listeners.filter((l) => l.event === event).forEach((l) => callbacks.get(l.handler)?.({ event, id: l.handler, payload: null }));
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: (cb: (e: unknown) => void) => { callbacks.set(++id, cb); return id; },
      unregisterCallback() {},
      async invoke(cmd: string, args: any) {
        if (cmd === 'native_material_support') return material === 'vibrancy' ? ['vibrancy'] : ['mica', 'acrylic'];
        if (cmd === 'set_native_material') return args.material;
        if (cmd === 'native_material_window_active') return w.__active;
        if (cmd === 'plugin:event|listen') { listeners.push({ event: args.event, handler: args.handler }); return args.handler; }
        return null;
      },
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    localStorage.setItem('floq.material', material === 'vibrancy' ? 'mica' : material);
  }, { material, active });
  await page.goto(`/e2e/harness/native-material.html${dialog ? `?dialog=${dialog}` : ''}`);
}

const attr = (page: Page) => page.locator('html').getAttribute('data-native-material');

/** Windows deactivates the window (or gives it back): state first, then the focus event Tauri would send. */
async function setActive(page: Page, value: boolean) {
  await page.evaluate((v) => { (window as any).__active = v; (window as any).__emit(v ? 'tauri://focus' : 'tauri://blur'); }, value);
}

/** Lowest alpha among the pixels inside `clip` (whole viewport by default): below 255 means the desktop shows through. */
async function minAlpha(page: Page, clip?: { x: number; y: number; width: number; height: number }) {
  await page.waitForTimeout(350); // dialog enter animations
  const png = (await page.screenshot({ omitBackground: true, clip, animations: 'disabled' })).toString('base64');
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const ctx = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height).data;
    let min = 255;
    for (let i = 3; i < px.length; i += 4) if (px[i] < min) min = px[i];
    return min;
  }, png);
}

test('focused acrylic keeps the translucent shell', async ({ page }) => {
  await open(page, 'acrylic');
  await expect.poll(() => attr(page)).toBe('acrylic');
  expect(await minAlpha(page)).toBeLessThan(200);
});

for (const dialog of [undefined, ...DIALOGS]) {
  test(`inactive acrylic window has no see-through pixel (${dialog ?? 'shell'})`, async ({ page }) => {
    await open(page, 'acrylic', dialog);
    await expect.poll(() => attr(page)).toBe('acrylic');
    await setActive(page, false);
    await expect.poll(() => attr(page)).toBeNull();
    expect(await minAlpha(page)).toBe(255);
    await setActive(page, true);
    await expect.poll(() => attr(page)).toBe('acrylic');
  });
}

test('a window that starts in the background is solid until it is focused', async ({ page }) => {
  await open(page, 'acrylic', undefined, false);
  await page.waitForTimeout(500);
  expect(await attr(page)).toBeNull();
  await setActive(page, true);
  await expect.poll(() => attr(page)).toBe('acrylic');
});

test('a blur event while Floq is still the foreground window (title bar drag, webview focus) keeps acrylic', async ({ page }) => {
  await open(page, 'acrylic');
  await expect.poll(() => attr(page)).toBe('acrylic');
  await page.evaluate(() => { (window as any).__emit('tauri://blur'); window.dispatchEvent(new Event('blur')); });
  await page.waitForTimeout(500);
  expect(await attr(page)).toBe('acrylic');
});

for (const dialog of DIALOGS) {
  test(`focused acrylic: the ${dialog} overlay is not see-through`, async ({ page }) => {
    await open(page, 'acrylic', dialog);
    await expect.poll(() => attr(page)).toBe('acrylic');
    const role = dialog === 'popover' ? '[data-slot="popover-content"]' : dialog === 'menu' ? '[role="menu"]' : '[role="dialog"]';
    await page.waitForTimeout(350);
    const box = (await page.locator(role).first().boundingBox())!;
    // Inset past the rounded corners.
    const clip = { x: box.x + 20, y: box.y + 8, width: box.width - 40, height: box.height - 16 };
    expect(await minAlpha(page, clip)).toBeGreaterThanOrEqual(SOLID_ENOUGH);
    // Whatever still lets the app's own content through must blur it.
    if (dialog === 'settings' || dialog === 'app') {
      await expect(page.locator(role)).toHaveCSS('backdrop-filter', /blur/);
    }
  });
}

test('reduced transparency makes acrylic solid', async ({ page }) => {
  await transparency(page, 'reduce');
  await open(page, 'acrylic');
  await page.waitForTimeout(500);
  expect(await attr(page)).toBeNull();
  expect(await minAlpha(page)).toBe(255);
});

for (const material of ['mica', 'vibrancy'] as const) {
  test(`${material} is unaffected by losing focus`, async ({ page }) => {
    await open(page, material, 'settings');
    await expect.poll(() => attr(page)).toBe(material);
    await setActive(page, false);
    await page.waitForTimeout(500);
    expect(await attr(page)).toBe(material);
    const alpha = await page.locator('[role="dialog"]').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(alpha).toBe('rgba(25, 36, 42, 0.56)');
  });
}

import { expect, test } from '@playwright/test';
import { boot } from './island-helpers';

const OUT = process.env.VOICE_SHOTS_DIR ?? '.tmp/shots/voice';
const voice = (phase: string, extra: Record<string, unknown> = {}) => ({ phase, level: 0, transcript: '', target: null, reply: null, confirmUntil: null, wakePhrase: 'olá floq', rev: 1, ...extra });
const STATES: [string, Record<string, unknown>][] = [
  ['1-ouvindo', voice('listening', { level: 0.7 })],
  ['2-transcrevendo', voice('transcribing')],
  ['3-confirmar', voice('confirm', { transcript: 'abre o terminal do projeto e roda os testes', confirmUntil: Date.now() + 60_000 })],
  ['4-enviado', voice('waiting', { transcript: 'abre o terminal do projeto e roda os testes', target: { id: 's1', title: 'Orchestrator' } })],
  ['5-falando', voice('speaking', { reply: 'Pronto. Os testes passaram e o build está limpo.', target: { id: 's1', title: 'Orchestrator' } })],
  ['6-erro', voice('error', { error: 'Microphone access was blocked.' })],
];

for (const [name, v] of STATES) {
  test(`voice island ${name}`, async ({ page }) => {
    await boot(page);
    await page.evaluate(s => (window as any).__emit('island:snapshot', s), { epoch: 'e1', revision: 2, connected: true, busy: [], items: [], voice: v });
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/island-${name}.png`, clip: { x: 0, y: 0, width: 440, height: 300 } });
  });
}

for (const state of ['ready', 'downloading']) {
  test(`voice settings ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1600 });
    await page.addInitScript(() => localStorage.setItem('floq.voice', JSON.stringify({ enabled: true })));
    await page.goto(`/e2e/harness/voice-settings.html?state=${state}`);
    await expect(page.getByText(/olá floq/i).first()).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/settings-${state}.png`, fullPage: true });
  });
}

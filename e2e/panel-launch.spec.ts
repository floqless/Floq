import { test, expect } from "@playwright/test";

test("agent opens visible browser and Android without a panel click, respects takeover", async ({ page }) => {
  const results: any[] = [];
  let launch!: (kind: string) => void;
  await page.routeWebSocket("**/fake-events", socket => {
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "panel-host") {
        launch = kind => socket.send(JSON.stringify({type:"panel-launch",id:kind,session:"s",kind}));
        launch("browser");
      } else results.push(frame);
    });
  });
  await page.goto("/e2e/harness/panel-launch.html");
  await expect(page.getByLabel("Browser address")).toBeVisible();
  await expect.poll(() => results[0]?.ok).toBe(true);
  await page.getByText("Take control").click();
  launch("browser");
  await expect.poll(() => results[1]?.error).toMatch(/user has control/);
  await page.getByText("Return control to agents").click();
  await page.getByRole("button",{name:"Close browser"}).click();
  launch("tiny");
  await expect.poll(() => results[2]?.ok).toBe(true);
  await expect(page.getByLabel("TinyDroid",{exact:true})).toBeVisible();
  launch("tiny");
  await expect.poll(() => results[3]?.ok).toBe(true);
  const calls = await page.evaluate(() => (window as any).calls);
  expect(calls.filter((c:any) => c.cmd === "tiny_start")).toHaveLength(1);
  expect(calls.find((c:any) => c.cmd === "tiny_start").params.online).toBe(false);
});

test("Ctrl K searches secret names and selects a row without revealing a value", async ({ page }) => {
  await page.routeWebSocket("**/fake-events", () => {});
  await page.goto("/e2e/harness/panel-launch.html");
  await page.waitForFunction(() => (window as any).isTauri);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox");
  await input.fill("example description");
  await expect(page.getByText("TEST_WIDGET_KEY")).toHaveCount(0);
  await input.fill("widget_key");
  await page.getByText("TEST_WIDGET_KEY").click();
  await expect(page.locator('tr[data-state="selected"]')).toContainText("TEST_WIDGET_KEY");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

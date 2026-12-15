import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1100, height: 820 } });

test("formatModelDecision mirrors runtime formatting across advice, fallback, effortApplied=false, and adaptive", async ({ page }) => {
  await page.goto("/e2e/harness/jev-routing.html?view=recruit");
  const formatted = await page.evaluate(async () => {
    const { formatModelDecision } = await import(/* @vite-ignore */ "/src/lib/model-decision.ts" as string);
    const base = {
      advisor: "jev-router",
      source: "typesafe/jev-1.14",
      tier: "strong",
      effort: "high",
      confidence: 0.87,
      defaultTier: "standard",
      finalTier: "strong",
      model: "claude-sonnet-4-5",
      reason: "advice",
      latencyMs: 142,
      costUsd: 0.00003,
      taskHash: "sha256:abc",
      taskChars: 50,
    };
    return {
      advised: formatModelDecision(base),
      cached: formatModelDecision({ ...base, reason: "cache", effortApplied: false }),
      adaptive: formatModelDecision({ ...base, adaptive: "upgraded from recent failures" }),
      timeout: formatModelDecision({ ...base, confidence: null, effort: null, model: "sonnet", reason: "timeout" }),
      noAdvisor: formatModelDecision({ ...base, advisor: null, confidence: null, effort: null, model: null, reason: "disabled" }),
    };
  });
  expect(formatted).toEqual({
    advised: "Auto → claude-sonnet-4-5 · strong · effort high (jev-router 0.87)",
    cached: "Auto → claude-sonnet-4-5 · strong · effort high (not applied) (jev-router 0.87, cache)",
    adaptive: "Auto → claude-sonnet-4-5 · strong · effort high (jev-router 0.87); from your outcomes: upgraded from recent failures",
    timeout: "Auto → sonnet (role default; jev-router timeout)",
    noAdvisor: "Auto → CLI default (role default)",
  });
});

for (const theme of ["light", "dark"] as const) {
  test(`NewAgentDialog shows auto hint when Jev is enabled and toasts decision after recruit (${theme})`, async ({ page }) => {
    await page.goto(`/e2e/harness/jev-routing.html?view=recruit&theme=${theme}&mode=advised&jev=1`);
    const dialog = page.getByRole("dialog");
    await dialog.locator("#agent-role").click();
    await page.getByRole("option", { name: /Implementer/ }).click();
    await expect(dialog.getByTestId("auto-model-hint")).toContainText("Model: Auto, chosen for this role (code-heavy) · Jev routing active.");
    await dialog.getByRole("button", { name: /^Create/ }).click();
    await expect(page.getByText("Auto → claude-sonnet-4-5 · strong · effort high (jev-router 0.87)")).toBeVisible();
    const inputs = await page.evaluate(() => (window as unknown as { __createdInputs: Array<{ model?: string; role?: string }> }).__createdInputs);
    expect(inputs[0]).toMatchObject({ role: "implementer", model: "auto" });

    // Timeout / role-default fallback case
    await page.goto(`/e2e/harness/jev-routing.html?view=recruit&theme=${theme}&mode=timeout&jev=1`);
    await page.getByRole("dialog").locator("#agent-role").click();
    await page.getByRole("option", { name: /Implementer/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Create/ }).click();
    await expect(page.getByText("Auto → sonnet (role default; jev-router timeout)")).toBeVisible();
  });

  test(`AgentNode, TerminalDialog, and SessionTerminal display advised and fallback decisions (${theme})`, async ({ page }) => {
    await page.goto(`/e2e/harness/jev-routing.html?view=details&theme=${theme}`);
    const advisedNode = page.locator('[data-id="s-advised"]');
    const timeoutNode = page.locator('[data-id="s-timeout"]');

    const advisedText = "Auto → claude-sonnet-4-5 · strong · effort high (jev-router 0.87)";
    const timeoutText = "Auto → sonnet (role default; jev-router timeout)";

    await expect(advisedNode.getByTestId("model-decision")).toContainText(advisedText);
    await expect(advisedNode.getByTestId("model-decision")).toHaveAttribute("title", advisedText);
    await expect(advisedNode.getByTestId("role-chip")).toHaveAttribute("title", `Implementer · ${advisedText}`);

    await expect(timeoutNode.getByTestId("model-decision")).toContainText(timeoutText);
    await expect(timeoutNode.getByTestId("model-decision")).toHaveAttribute("title", timeoutText);
    await expect(timeoutNode.getByTestId("role-chip")).toHaveAttribute("title", `Implementer · ${timeoutText}`);

    // TerminalDialog shows the decision in its toolbar
    await page.getByRole("button", { name: "Open advised dialog" }).click();
    await expect(page.getByRole("dialog").getByTestId("model-decision")).toContainText(advisedText);
    await expect(page.getByRole("dialog").getByTestId("model-decision")).toHaveAttribute("title", advisedText);
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

    await page.getByRole("button", { name: "Open timeout dialog" }).click();
    await expect(page.getByRole("dialog").getByTestId("model-decision")).toContainText(timeoutText);

    // SessionTerminal titlebar slot shows the decision when full-view titlebarActions is active
    await page.goto(`/e2e/harness/jev-routing.html?view=terminal&theme=${theme}&mode=advised`);
    await expect(page.getByTestId("titlebar").getByTestId("model-decision")).toContainText(advisedText);
  });

  test(`Settings > Plugins shows one-time privacy notice when turning jev-router on (${theme})`, async ({ page }) => {
    await page.goto(`/e2e/harness/jev-routing.html?view=plugins&theme=${theme}&install=1`);
    await page.evaluate(() => localStorage.removeItem("floq:jev-router-privacy-ack"));

    const row = page.locator('[data-plugin="jev-router"]');
    const userSwitch = row.getByRole("switch", { name: "Use Jev model routing" });
    await expect(userSwitch).not.toBeChecked();

    // First toggle ON -> shows privacy notice; cancelling leaves switch OFF and does not call setPluginEnabled
    await userSwitch.click();
    const notice = page.locator('[data-slot="jev-privacy-dialog"]');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Recruit task text (up to 4 KB, scrubbed) is sent to OpenRouter/TypeSafe to choose a model.");
    await expect(notice).toContainText("no EU in-region routing");
    await notice.getByRole("button", { name: "Cancel" }).click();
    await expect(notice).toBeHidden();
    await expect(userSwitch).not.toBeChecked();
    expect(await page.evaluate(() => (window as unknown as { __calls: unknown[] }).__calls)).toEqual([]);

    // Second toggle ON -> confirm turns it ON and persists acknowledgment
    await userSwitch.click();
    await expect(notice).toBeVisible();
    await notice.locator('[data-slot="jev-privacy-confirm"]').click();
    await expect(notice).toBeHidden();
    await expect(userSwitch).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("floq:jev-router-privacy-ack"))).toBe("1");

    // Toggle OFF then back ON -> no re-prompt
    await userSwitch.click();
    await expect(userSwitch).not.toBeChecked();
    await userSwitch.click();
    await expect(notice).toHaveCount(0);
    await expect(userSwitch).toBeChecked();

    const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ name: string; args: unknown }> }).__calls);
    expect(calls).toEqual([
      { name: "setPluginEnabled", args: { id: "jev-router", enabled: true, level: "user" } },
      { name: "setPluginEnabled", args: { id: "jev-router", enabled: false, level: "user" } },
      { name: "setPluginEnabled", args: { id: "jev-router", enabled: true, level: "user" } },
    ]);
  });
}

test("Settings > Plugins admin install toggle also prompts once when unacknowledged", async ({ page }) => {
  await page.goto("/e2e/harness/jev-routing.html?view=plugins&install=0&admin=1");
  await page.evaluate(() => localStorage.removeItem("floq:jev-router-privacy-ack"));

  const row = page.locator('[data-plugin="jev-router"]');
  const installSwitch = row.getByRole("switch", { name: /(Enable|Disable) Jev model routing for this runtime/ });
  await expect(installSwitch).not.toBeChecked();

  await installSwitch.click();
  const notice = page.locator('[data-slot="jev-privacy-dialog"]');
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Cancel" }).click();
  await expect(installSwitch).not.toBeChecked();

  await installSwitch.click();
  await notice.locator('[data-slot="jev-privacy-confirm"]').click();
  await expect(installSwitch).toBeChecked();

  // Subsequent "On for me" toggle does not re-prompt
  const userSwitch = row.getByRole("switch", { name: "Use Jev model routing" });
  await userSwitch.click();
  await expect(notice).toHaveCount(0);
  await expect(userSwitch).toBeChecked();
});

test("NewAgentDialog does not crash when PluginsProvider is absent (roles harness)", async ({ page }) => {
  await page.goto("/e2e/harness/roles.html");
  const dialog = page.getByRole("dialog");
  await dialog.locator("#agent-role").click();
  await page.getByRole("option", { name: /Reviewer/ }).click();
  await expect(dialog.getByTestId("auto-model-hint")).toContainText("Model: Auto, chosen for this role (balanced).");
  await dialog.getByRole("button", { name: /^Create/ }).click();
  await expect.poll(() => page.title()).toBe("created:reviewer");
});

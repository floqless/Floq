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
  test(`NewAgentDialog has no role choice and toasts the model decision after create (${theme})`, async ({ page }) => {
    await page.goto(`/e2e/harness/jev-routing.html?view=recruit&theme=${theme}&mode=advised&jev=1`);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: /^Create/ })).toBeEnabled();
    await expect(dialog.getByText(/role|orchestrator/i)).toHaveCount(0);
    await dialog.getByRole("button", { name: /^Create/ }).click();
    await expect(page.getByText("Auto → claude-sonnet-4-5 · strong · effort high (jev-router 0.87)")).toBeVisible();
    const inputs = await page.evaluate(() => (window as unknown as { __createdInputs: Array<{ model?: string; role?: string }> }).__createdInputs);
    expect(inputs[0]).not.toHaveProperty("role");

    // Timeout / role-default fallback case
    await page.goto(`/e2e/harness/jev-routing.html?view=recruit&theme=${theme}&mode=timeout&jev=1`);
    await page.getByRole("dialog").getByRole("button", { name: /^Create/ }).click();
    await expect(page.getByText("Auto → sonnet (role default; jev-router timeout)")).toBeVisible();
  });

  test(`AgentNode, TerminalDialog, and SessionTerminal display advised and fallback decisions (${theme})`, async ({ page }) => {
    await page.goto(`/e2e/harness/jev-routing.html?view=details&theme=${theme}`);
    const advisedNode = page.locator('[data-id="s-advised"]');
    const timeoutNode = page.locator('[data-id="s-timeout"]');

    const advisedText = "Auto → claude-sonnet-4-5 · strong · effort high (jev-router 0.87)";
    const timeoutText = "Auto → sonnet (role default; jev-router timeout)";

    // The badge shows only the pick; the reason is in its tooltip and accessible name.
    const advisedBadge = "Auto → claude-sonnet-4-5";
    const timeoutBadge = "Auto → sonnet";

    await expect(advisedNode.getByTestId("model-decision")).toHaveText(advisedBadge);
    await expect(advisedNode.getByTestId("model-decision")).toHaveAttribute("title", advisedText);
    await expect(advisedNode.getByTestId("role-chip")).toHaveAttribute("title", `Implementer · ${advisedText}`);

    await expect(timeoutNode.getByTestId("model-decision")).toHaveText(timeoutBadge);
    await expect(timeoutNode.getByTestId("model-decision")).toHaveAttribute("title", timeoutText);
    await expect(timeoutNode.getByTestId("role-chip")).toHaveAttribute("title", `Implementer · ${timeoutText}`);

    // TerminalDialog shows the decision in its toolbar
    await page.getByRole("button", { name: "Open advised dialog" }).click();
    await expect(page.getByRole("dialog").getByTestId("model-decision")).toHaveText(advisedBadge);
    await expect(page.getByRole("dialog").getByTestId("model-decision")).toHaveAttribute("title", advisedText);
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

    await page.getByRole("button", { name: "Open timeout dialog" }).click();
    await expect(page.getByRole("dialog").getByTestId("model-decision")).toHaveText(timeoutBadge);
    await expect(page.getByRole("dialog").getByTestId("model-decision")).toHaveAttribute("title", timeoutText);

    // SessionTerminal titlebar slot shows the decision when full-view titlebarActions is active
    await page.goto(`/e2e/harness/jev-routing.html?view=terminal&theme=${theme}&mode=advised`);
    await expect(page.getByTestId("titlebar").getByTestId("model-decision")).toHaveText(advisedBadge);
    await expect(page.getByTestId("titlebar").getByTestId("model-decision")).toHaveAttribute("title", advisedText);
  });

  test(`Settings > Model routing says what leaves the computer, saves changes and never shows a key (${theme})`, async ({ page }) => {
    await page.goto(`/e2e/harness/jev-routing.html?view=settings&theme=${theme}`);
    const calls = () => page.evaluate(() => (window as unknown as { __calls: Array<{ name: string; args: unknown }> }).__calls);
    const enabled = page.getByRole("switch", { name: "Pick models with Jev" });
    await expect(enabled).not.toBeChecked();
    await expect(enabled).toHaveAccessibleDescription(/its role and up to 4 KB of its task leave your computer.*outside the EU/);

    await enabled.click();
    await expect(enabled).toBeChecked();
    await page.getByRole("switch", { name: "Also send the role" }).click();
    await expect(enabled).not.toHaveAccessibleDescription(/its role and/);

    await page.getByRole("button", { name: "Add key for TypeSafe" }).click();
    await page.getByLabel("TypeSafe API key").fill("fixture-key");
    await page.getByRole("button", { name: "Save key" }).click();
    await expect(page.getByRole("button", { name: "Replace for TypeSafe" })).toBeVisible();
    await expect(page.getByText("fixture-key")).toHaveCount(0);
    await page.getByRole("button", { name: "Remove the key for TypeSafe" }).click();
    await expect(page.getByRole("button", { name: "Add key for TypeSafe" })).toBeVisible();

    expect(await calls()).toEqual([
      { name: "setModelRouting", args: { enabled: true } },
      { name: "setModelRouting", args: { sendRole: false } },
      { name: "setModelRouting", args: { keys: { JEV_API_KEY: "set" } } },
      { name: "setModelRouting", args: { keys: { JEV_API_KEY: null } } },
    ]);
  });
}

test("Settings > Model routing cannot be turned on without a key", async ({ page }) => {
  await page.goto("/e2e/harness/jev-routing.html?view=settings&key=0");
  await expect(page.getByRole("switch", { name: "Pick models with Jev" })).toBeDisabled();
  await expect(page.getByText("Add an API key below to use it.")).toBeVisible();
});

import { expect, test, type Page } from "@playwright/test";

const open = async (page: Page, name: string) => {
  await page.goto(`/e2e/harness/storage-sense.html?case=${name}`);
  await expect(page.getByRole("dialog", { name: "Storage" })).toBeVisible();
};
const log = (page: Page) => page.evaluate(() => (window as unknown as { __log: { cleaned: string[][]; checks: number; saved: unknown[] } }).__log);
const group = (page: Page, id: string) => page.locator(`[data-group="${id}"]`);

test("only leftovers are ticked, the total follows the ticks, and the cleanup asks first", async ({ page }) => {
  await open(page, "rich");
  await expect(page.getByTestId("ss-free")).toHaveText("95 GB free of 250 GB");
  for (const id of ["work", "build", "temp", "leftovers"]) await expect(group(page, id).getByRole("checkbox")).toBeChecked();
  for (const id of ["packages", "dependencies", "conversations"]) await expect(group(page, id).getByRole("checkbox")).not.toBeChecked();
  await expect(group(page, "work")).toContainText("4.3 GB");
  const go = page.getByRole("button", { name: /^Free up/ });
  await expect(go).toHaveText("Free up 8.5 GB");
  await group(page, "build").getByRole("checkbox").click();
  await expect(go).toHaveText("Free up 5.2 GB");
  await go.click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("Free up 5.2 GB?");
  await expect(ask).not.toContainText("Build output");
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect((await log(page)).cleaned).toEqual([]);
  await go.click();
  await ask.getByRole("button", { name: /^Free up/ }).click();
  expect((await log(page)).cleaned).toEqual([["worktree", "sibling", "orphan", "branch", "tmp", "scratchpad", "agentCache", "checkpoint", "removedHomes"]]);
});

test("removing conversations is spelled out before it happens", async ({ page }) => {
  await open(page, "rich");
  await group(page, "conversations").getByRole("checkbox").click();
  await page.getByRole("button", { name: /^Free up/ }).click();
  await expect(page.getByRole("alertdialog")).toContainText("2 of your old conversations. They cannot be brought back.");
});

test("items open in place with readable paths, and kept work says why", async ({ page }) => {
  await open(page, "rich");
  await group(page, "work").getByRole("button", { name: "3 items" }).click();
  await expect(group(page, "work").getByTestId("ss-items")).toContainText("~/.floq/worktrees/11111111");
  const kept = page.getByTestId("ss-kept");
  await kept.getByRole("button").click();
  await expect(kept).toContainText("2 uncommitted file(s)");
  await expect(kept).toContainText("such as .env");
  await expect(page.getByRole("dialog")).not.toContainText("/tmp/running");
});

test("the dialog keeps its size, and the action stays in view, on every tab", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 620 });
  await open(page, "rich");
  const box = () => page.getByRole("dialog").boundingBox();
  await page.getByRole("dialog").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const before = await box();
  await expect(page.getByRole("button", { name: /^Free up/ })).toBeInViewport();
  await page.getByRole("tab", { name: "What uses space" }).click();
  await expect(page.getByRole("list", { name: "Space by kind" })).toContainText("over 11 GB");
  await expect(page.getByRole("list", { name: "Largest folders" })).toContainText("/tmp/skills-4f9a2c");
  expect(await box()).toEqual(before);
  await page.getByRole("tab", { name: "Automatic" }).click();
  expect(await box()).toEqual(before);
});

test("automatic: own files are off, a choice saves at once for the whole group", async ({ page }) => {
  await open(page, "rich");
  await page.getByRole("tab", { name: "Automatic" }).click();
  await expect(page.getByRole("combobox", { name: "Old conversations" })).toHaveText("Never");
  await expect(page.getByRole("combobox", { name: "Finished agent work" })).toHaveText("Recommended");
  await page.getByRole("combobox", { name: "Finished agent work" }).click();
  await page.getByRole("option", { name: "Unused for 60 days" }).click();
  await expect(page.getByRole("combobox", { name: "Finished agent work" })).toHaveText("Unused for 60 days");
  await page.getByRole("combobox", { name: "Clean up automatically" }).click();
  await page.getByRole("option", { name: "Off" }).click();
  await expect(page.getByRole("combobox", { name: "Old conversations" })).toBeDisabled();
  expect((await log(page)).saved).toEqual([{ worktreeDays: 60, siblingDays: 60, orphanDays: 60, branchDays: 60 }, { mode: "off" }]);
  await expect(page.getByRole("list", { name: "Recent cleanups" })).toContainText("Freed 1.1 GB, 1 could not be removed");
});

test("every state says what is going on and what to do", async ({ page }) => {
  await open(page, "low");
  await expect(page.getByTestId("ss-status")).toContainText("Space is low");
  await open(page, "lowNothing");
  await expect(page.getByTestId("ss-status")).toContainText("nothing here can be removed safely");
  await open(page, "nothing");
  await expect(page.getByTestId("ss-nothing")).toContainText("Nothing to clean up");
  await expect(page.getByRole("button", { name: /^Free up/ })).toHaveCount(0);
  await open(page, "error");
  await expect(page.getByTestId("ss-status")).toContainText("took too long to answer");
  await open(page, "checking");
  await expect(page.getByTestId("ss-footer")).toHaveText("Checking your disk");
  await expect(page.getByRole("button", { name: /^Free up/ })).toBeEnabled();
  await open(page, "cleaning");
  await expect(page.getByTestId("ss-footer")).toHaveText("Cleaning up, 2.1 GB so far");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(group(page, "work").getByRole("checkbox")).toBeDisabled();
  await open(page, "asleep");
  await expect(page.getByTestId("ss-status")).toContainText("asleep");
  await expect(page.getByRole("button", { name: /^Free up/ })).toBeDisabled();
  await open(page, "fresh");
  await page.getByRole("button", { name: "Check now" }).click();
  expect((await log(page)).checks).toBe(1);
  await open(page, "failed");
  await expect(page.getByRole("alert")).toContainText("could not be loaded");
});

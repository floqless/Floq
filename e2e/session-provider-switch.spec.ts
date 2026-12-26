import { expect, test, type Page } from "@playwright/test";

const base = "https://runtime.provider-switch.test";
const user = { id: "u1", name: "Ari", email: "ari@example.test" };
const providers = ["claude", "codex", "opencode", "antigravity"];
const agent = (id: string, title: string, provider = "claude") => ({
    id, title, provider, model: provider === "codex" ? "gpt-test" : null, state: "running",
    activity: "idle", cwd: "/home/ari/project", cols: 80, rows: 24,
    createdAt: "2026-11-12T00:00:00Z", startedAt: "2026-11-12T00:00:00Z", endedAt: null,
    exitCode: null, signal: null, pid: 1, seq: 0, bufferedBytes: 0,
    droppedBytes: 0, resumeCount: 0, sleepReason: null, codexAccountId: provider === "codex" ? "primary" : null,
});
const accounts = [
    { id: "primary", label: "Personal", state: "disconnected", plan: null, expiresAt: null, detail: null },
    { id: "work", label: "Work", state: "connected", plan: "Pro", expiresAt: null, detail: null },
];

async function openAgent(page: Page, options: { provider?: string; activity?: string; failOnce?: boolean; supported?: boolean; overlay?: boolean } = {}) {
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    const first = { ...agent("a1", "Planner", options.provider), activity: options.activity ?? "idle" };
    const second = agent("a2", "Builder");
    await page.addInitScript(({ user, base }) => {
        localStorage.setItem("floq.connection", JSON.stringify({ baseUrl: base, token: "t", user }));
        class Quiet {
            readyState = 3;
            close() {}
            send() {}
            addEventListener() {}
            removeEventListener() {}
        }
        (window as unknown as { WebSocket: unknown }).WebSocket = Quiet;
    }, { user, base });
    await page.route(base + "/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        let status = 200;
        let value: unknown = {};
        if (path === "/api/auth/get-session") value = { user };
        else if (path === "/v1/organizations") value = { organizations: [{ id: "personal", name: "Personal", slug: "personal", role: "owner", personal: true, members: [] }] };
        else if (path === "/v1/projects") value = { projects: [] };
        else if (path === "/v1/info") value = {
            server: { name: "floq-runtime", providers, capabilities: options.supported === false ? [] : ["session-provider-switch"] },
            providers: providers.map((id) => ({ id,
                available: id !== "antigravity" || options.overlay,
                apiKeyConfigured: id === "antigravity" ? options.overlay : undefined,
                models: id === "codex" ? [{ id: "gpt-test", label: "Test model" }] : [],
            })),
        };
        else if (path === "/v1/providers/status") value = { claude: { connected: true }, codex: { connected: false }, antigravity: { connected: false } };
        else if (path === "/v1/providers/claude/accounts") value = { accounts: [{ slot: "primary", label: "Claude Team", plan: null, active: true, status: "connected" }] };
        else if (path === "/v1/providers/codex/accounts") value = { accounts };
        else if (path === "/v1/sessions") value = { sessions: [first, second] };
        else if (/^\/v1\/sessions\/[^/]+\/provider$/.test(path) && request.method() === "POST") {
            const body = request.postDataJSON();
            requests.push({ path, body });
            if (options.failOnce && requests.length === 1) {
                status = 409;
                value = { error: { code: "agent_busy", message: "The agent became busy. Try again after it finishes." } };
            } else {
                Object.assign(first, body);
                value = { session: first };
            }
        }
        await route.fulfill({ status, json: value });
    });
    await page.setViewportSize({ width: 900, height: 650 });
    await page.goto(`/e2e/harness/terminal-plus.html?${options.overlay ? "overlay" : "agents"}`);
    if (options.supported === false) {
        await expect(page.getByRole("button", { name: "Review changes" })).toBeVisible();
    } else {
        await expect(page.getByRole("button", { name: "Switch provider for Planner" })).toBeVisible();
    }
    return requests;
}

test("shows provider readiness and only switches the focused agent after confirmation", async ({ page }) => {
    const requests = await openAgent(page);
    const trigger = page.getByRole("button", { name: "Switch provider for Planner" });
    await expect(page.getByRole("button", { name: "Switch provider for Builder" })).toHaveCount(0);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Switch provider" });
    await expect(dialog.getByRole("button", { name: /Claude Code.*Claude Team.*Current/ })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /OpenCode.*Ready/ })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: /Antigravity.*CLI unavailable/ })).toBeDisabled();
    await dialog.getByRole("button", { name: /Codex.*1 connected account.*Ready/ }).click();
    const confirm = dialog.getByRole("button", { name: "Switch and restart" });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("combobox", { name: "Codex account" }).click();
    await expect(page.getByRole("option", { name: "Personal" })).toHaveCount(0);
    await page.getByRole("option", { name: "Work · Pro" }).click();
    await expect(dialog.getByText(/starts a new conversation/)).toBeVisible();
    await expect(confirm).toBeEnabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(requests).toEqual([]);

    await trigger.click();
    await dialog.getByRole("button", { name: /Codex.*Ready/ }).click();
    await dialog.getByRole("combobox", { name: "Codex account" }).click();
    await page.getByRole("option", { name: "Work · Pro" }).click();
    await dialog.getByRole("button", { name: "Model", exact: true }).click();
    await page.getByRole("menuitem", { name: /Test model/ }).click();
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toHaveText("Codex");
    expect(requests).toEqual([{ path: "/v1/sessions/a1/provider", body: { provider: "codex", model: "gpt-test", codexAccountId: "work" } }]);
});

test("changes Codex accounts without changing model and surfaces a server-side conflict", async ({ page }) => {
    const requests = await openAgent(page, { provider: "codex", failOnce: true });
    await page.getByRole("button", { name: "Switch provider for Planner" }).click();
    const dialog = page.getByRole("dialog", { name: "Switch provider" });
    await expect(dialog.getByRole("button", { name: /Codex.*Personal.*disconnected.*Current/ })).toBeVisible();
    await expect(dialog.getByText(/resumes its Codex conversation/)).toBeVisible();
    const account = dialog.getByRole("combobox", { name: "Codex account" });
    await account.click();
    await page.getByRole("option", { name: "Work · Pro" }).click();
    const confirm = dialog.getByRole("button", { name: "Switch and restart" });
    await confirm.click();
    await expect(dialog.getByRole("alert")).toContainText("The agent became busy.");
    await expect(dialog).toBeVisible();
    await confirm.click();
    await expect(dialog).toBeHidden();
    expect(requests).toEqual(Array.from({ length: 2 }, () => ({
        path: "/v1/sessions/a1/provider", body: { provider: "codex", codexAccountId: "work" },
    })));
});

test("warns before restarting an agent with a pending prompt, and switches only on confirmation", async ({ page }) => {
    const requests = await openAgent(page, { activity: "waiting-for-input" });
    await page.getByRole("button", { name: "Switch provider for Planner" }).click();
    const dialog = page.getByRole("dialog", { name: "Switch provider" });
    await dialog.getByRole("button", { name: /OpenCode.*Ready/ }).click();
    await expect(dialog.getByText("This agent is waiting at a permission or choice prompt. Switching will dismiss it.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Switch and restart" })).toHaveCount(0);
    const confirm = dialog.getByRole("button", { name: "Switch anyway" });
    await expect(confirm).toBeEnabled();
    expect(requests).toEqual([]);
    await confirm.click();
    await expect(dialog).toBeHidden();
    expect(requests).toEqual([{ path: "/v1/sessions/a1/provider", body: { provider: "opencode", model: null } }]);
});

test("keeps provider switching hidden on older runtimes", async ({ page }) => {
    await openAgent(page, { supported: false });
    await expect(page.getByRole("button", { name: /Switch provider for/ })).toHaveCount(0);
});

test("switches to Antigravity with a Gemini API key from the canvas terminal dialog", async ({ page }) => {
    const requests = await openAgent(page, { overlay: true });
    const terminal = page.getByRole("dialog", { name: "Planner" });
    await terminal.getByRole("button", { name: "Switch provider for Planner" }).click();
    const dialog = page.getByRole("dialog", { name: "Switch provider" });
    await dialog.getByRole("button", { name: /Antigravity.*Gemini API key configured.*Ready/ }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(terminal).toBeVisible();
    expect(requests).toEqual([]);

    const trigger = terminal.getByRole("button", { name: "Switch provider for Planner" });
    await trigger.click();
    await dialog.getByRole("button", { name: /Antigravity.*Ready/ }).click();
    await dialog.getByRole("button", { name: "Switch and restart" }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toHaveAttribute("title", "Switch provider · Antigravity");
    expect(requests).toEqual([{ path: "/v1/sessions/a1/provider", body: { provider: "antigravity", model: null } }]);
});

#!/usr/bin/env node
// Small stdio-to-HTTP adapter for providers whose MCP config cannot safely expand HTTP auth headers.
// Playwright and the browser worker run once per user in the runtime, not in this adapter.
import { createInterface } from "node:readline";

const apiUrl = process.env.FLOQ_API_URL;
const token = process.env.FLOQ_AGENT_TOKEN;
if (!apiUrl || !token) {
  console.error("floq-browser: session credentials are unavailable");
  process.exit(2);
}

const endpoint = new URL("/internal/browser/mcp", apiUrl).toString();
let mcpSessionId: string | undefined;
let queue = Promise.resolve();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

function emit(message: unknown): void {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function messages(contentType: string, text: string): unknown[] {
  if (contentType.includes("text/event-stream")) {
    return text.split(/\r?\n/).filter((line) => line.startsWith("data: ")).flatMap((line) => {
      try { return [JSON.parse(line.slice(6))]; } catch { return []; }
    });
  }
  if (!text) return [];
  try { return [JSON.parse(text)]; } catch { return []; }
}

async function forward(message: Record<string, unknown>): Promise<void> {
  const headers: Record<string, string> = {
    Authorization: "Bearer " + token,
    Accept: "application/json, text/event-stream",
  };
  if (message.method === "initialize" || message.method === "notifications/initialized") headers["Content-Type"] = "application/json";
  else headers["Content-Type"] = "application/json";
  if (mcpSessionId) headers["mcp-session-id"] = mcpSessionId;
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(600_000),
  });
  const responseSessionId = response.headers.get("mcp-session-id");
  if (responseSessionId) mcpSessionId = responseSessionId;
  const text = await response.text();
  if (!response.ok) {
    if (message.id !== undefined) emit({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "Browser MCP request failed (HTTP " + response.status + ")" } });
    return;
  }
  for (const result of messages(response.headers.get("content-type") ?? "", text)) emit(result);
}

input.on("line", (line) => {
  queue = queue.then(async () => {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== "object" || Array.isArray(message)) return;
    try { await forward(message as Record<string, unknown>); }
    catch {
      const request = message as Record<string, unknown>;
      if (request.id !== undefined) emit({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "Could not reach the Floq browser MCP endpoint" } });
    }
  });
});
input.on("close", () => {
  queue = queue.then(async () => {
    if (!mcpSessionId) return;
    try { await fetch(endpoint, { method: "DELETE", headers: { Authorization: "Bearer " + token, "mcp-session-id": mcpSessionId }, signal: AbortSignal.timeout(1_000) }); } catch { /* Runtime cleanup also expires idle transports. */ }
  }).catch(() => undefined);
});

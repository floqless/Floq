import { estimateModelCost, modelPrice } from "./modelPrices.js";
import { closeSync, fstatSync, readSync } from "node:fs";
import type pg from "pg";
import type { SessionManager } from "./manager.js";
import { safeOpen } from "./nativeTitle.js";
import type { SessionSummary } from "./types.js";

export type OpsStatsRange = "24h" | "7d" | "30d";
export interface UsageTurn { at: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; toolCalls: number; toolErrors: number; toolNames?: string[]; assistantTurn?: boolean; deduplicationKey?: string }
const n = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
const obj = (value: unknown): Record<string, any> => value && typeof value === "object" ? value as Record<string, any> : {};

/** Parse assistant usage records, discarding Claude's duplicate streamed records by message/request identity. */
export function parseClaudeUsage(text: string): UsageTurn[] {
  const result: UsageTurn[] = [], seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    let row: Record<string, any>;
    try { row = JSON.parse(line); } catch { continue; }
    const message = obj(row.message);
    if (row.type === "user" && Array.isArray(message.content)) {
      // Tool results come back in user records; count failed ones as tool errors (no tokens, not an assistant turn).
      const errors = message.content.filter((x: any) => x?.type === "tool_result" && x?.is_error === true).length;
      if (errors) result.push({ at: String(row.timestamp ?? new Date(0).toISOString()), model: "unknown", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, toolCalls: 0, toolErrors: errors, assistantTurn: false, deduplicationKey: "err:" + String(row.uuid ?? "") });
      continue;
    }
    if (row.type !== "assistant" || !message.usage) continue;
    const identity = `${message.id ?? row.uuid ?? ""}:${row.requestId ?? row.request_id ?? ""}`;
    if (identity !== ":" && seen.has(identity)) continue;
    if (identity !== ":") seen.add(identity);
    const usage = obj(message.usage), content = Array.isArray(message.content) ? message.content : [];
    const calls = content.filter((x: any) => x?.type === "tool_use");
    result.push({ at: String(row.timestamp ?? row.created_at ?? new Date(0).toISOString()), model: String(message.model ?? "unknown"), inputTokens: n(usage.input_tokens), outputTokens: n(usage.output_tokens), cacheReadTokens: n(usage.cache_read_input_tokens), cacheWriteTokens: n(usage.cache_creation_input_tokens), toolCalls: calls.length, toolErrors: content.filter((x: any) => x?.type === "tool_result" && x?.is_error === true).length, toolNames: calls.map((x: any)=>String(x.name ?? "unknown")), deduplicationKey: identity });
  }
  return result;
}

/** Codex rollout token_count records are cumulative snapshots; retain only positive per-field deltas. */
export function parseCodexUsage(text: string, previousTotals: Record<string, number> = {}): UsageTurn[] {
  const result: UsageTurn[] = [];
  let prior: Record<string, number> = { ...previousTotals };
  let model = "unknown";
  for (const line of text.split(/\r?\n/)) {
    let row: Record<string, any>;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.type === "session_meta" && typeof row.payload?.model === "string") model = row.payload.model;
    if (row.type === "response_item" && row.payload?.type === "function_call") {
      result.push({ at:String(row.timestamp ?? new Date(0).toISOString()), model, inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, toolCalls:1, toolErrors:0, toolNames:[String(row.payload.name ?? "unknown")], assistantTurn:false });
      continue;
    }
    if (row.type !== "event_msg" || row.payload?.type !== "token_count") continue;
    const info = obj(row.payload.info), last = obj(info.last_token_usage), total = obj(info.total_token_usage);
    const current = Object.keys(total).length ? total : last;
    const fields = ["input_tokens", "output_tokens", "cached_input_tokens"];
    const delta = Object.fromEntries(fields.map((field) => [field, Math.max(0, n(current[field]) - n(prior[field]))]));
    prior = Object.fromEntries(fields.map((field) => [field, n(current[field])]));
    if (!Object.values(delta).some(Boolean)) continue;
    model = String(info.model ?? row.payload.model ?? model);
    result.push({ at: String(row.timestamp ?? new Date(0).toISOString()), model, inputTokens: delta.input_tokens!, outputTokens: delta.output_tokens!, cacheReadTokens: delta.cached_input_tokens!, cacheWriteTokens: 0, toolCalls: 0, toolErrors: 0 });
  }
  return result;
}

export function costOfTurn(turn: UsageTurn): number { return estimateModelCost(turn.model, turn.inputTokens, turn.outputTokens, turn.cacheWriteTokens, turn.cacheReadTokens); }
export function cacheSavingsOfTurn(turn: UsageTurn): number { const price = modelPrice(turn.model); return price ? turn.cacheReadTokens * (price.input - price.cacheRead) / 1_000_000 : 0; }

const MAX_BYTES_PER_REQUEST = 4 * 1024 * 1024;
const responseCache = new Map<string, { at: number; value: unknown }>();
const transcriptCache = new Map<string, { size: number; mtime: number; carry: string; turns: UsageTurn[]; codexTotals: Record<string, number> }>();
const rangeMs: Record<OpsStatsRange, number> = { "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 };
const roundCost = (value: number) => Number(value.toFixed(4));
const emptyResponse = (range: OpsStatsRange, from: Date, to: Date, bucket: "hour" | "day") => ({
  range, from: from.toISOString(), to: to.toISOString(), generatedAt: new Date().toISOString(), bucket,
  totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, estCostUsd: 0, cacheHitRate: 0, cacheSavingsUsd: 0, turns: 0, toolCalls: 0, toolErrors: 0, sessionsActive: 0 },
  previous: { totalTokens: 0, estCostUsd: 0, turns: 0 }, series: [], byModel: [], byProject: [], topSessions: [], tools: [],
  ops: { agents: { running: 0, sleeping: 0, starting: 0, failed: 0, total: 0 }, createdInRange: 0, failedInRange: 0, decisions: { pending: 0, answeredInRange: 0, medianAnswerSeconds: null }, approvals: { pending: 0, grantedInRange: 0, deniedInRange: 0, medianAnswerSeconds: null }, subagents: { awake: 0, total: 0 }, accountSwitches: null },
  coverage: { sessionsScanned: 0, sessionsWithoutUsage: 0, providersWithoutTokenData: ["opencode", "antigravity", "acp"] },
});

function incrementalTurns(source: { path: string; home: string; uid: number; provider: "claude" | "codex" }): UsageTurn[] | null {
  const opened = safeOpen(source.path, Number.MAX_SAFE_INTEGER, source.home, source.uid);
  if (!opened) return null;
  try {
    const stat = fstatSync(opened.fd), key = source.path;
    let cache = transcriptCache.get(key);
    if (!cache || opened.size < cache.size || stat.mtimeMs < cache.mtime || (opened.size === cache.size && cache.mtime > 0 && stat.mtimeMs !== cache.mtime)) cache = { size: 0, mtime: 0, carry: "", turns: [], codexTotals: {} };
    const count = Math.min(MAX_BYTES_PER_REQUEST, Math.max(0, opened.size - cache.size));
    if (count > 0) {
      const bytes = Buffer.allocUnsafe(count), got = readSync(opened.fd, bytes, 0, count, cache.size);
      const lines = (cache.carry + bytes.subarray(0, got).toString("utf8")).split(/\r?\n/);
      cache.carry = lines.pop() ?? "";
      if (source.provider === "claude") {
        const existing = new Set(cache.turns.map((turn) => turn.deduplicationKey));
        cache.turns.push(...parseClaudeUsage(lines.join("\n")).filter((turn) => !turn.deduplicationKey || !existing.has(turn.deduplicationKey)));
      } else {
        const fresh = parseCodexUsage(lines.join("\n"), cache.codexTotals);
        cache.turns.push(...fresh);
        for (const turn of fresh) {
          cache.codexTotals.input_tokens = (cache.codexTotals.input_tokens ?? 0) + turn.inputTokens;
          cache.codexTotals.output_tokens = (cache.codexTotals.output_tokens ?? 0) + turn.outputTokens;
          cache.codexTotals.cached_input_tokens = (cache.codexTotals.cached_input_tokens ?? 0) + turn.cacheReadTokens;
        }
      }
      cache.size += got;
      cache.mtime = stat.mtimeMs;
      transcriptCache.set(key, cache);
      while (transcriptCache.size > 1_000) transcriptCache.delete(transcriptCache.keys().next().value!);
    }
    return cache.turns;
  } finally { closeSync(opened.fd); }
}

export async function getOpsStats(input: { userId: string; range: OpsStatsRange; projectId?: string; pool: Pick<pg.Pool, "query">; manager: SessionManager; orgId?: string }): Promise<unknown> {
  const cacheKey = `${input.userId}:${input.range}:${input.projectId ?? ""}`;
  const cached = responseCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  const toMs = Date.now(), fromMs = toMs - rangeMs[input.range], previousFromMs = fromMs - rangeMs[input.range];
  const from = new Date(fromMs), to = new Date(toMs), previousFrom = new Date(previousFromMs);
  const bucket: "hour" | "day" = input.range === "24h" ? "hour" : "day";
  const output: any = emptyResponse(input.range, from, to, bucket);
  let scope = "", params: unknown[] = [input.userId];
  if (input.projectId) {
    const visible = await input.pool.query("SELECT 1 FROM floq_projects WHERE id=$1 AND user_id=$2 LIMIT 1", [input.projectId, input.userId]);
    if (!visible.rowCount) throw Object.assign(new Error("Project not found"), { status: 404 });
    scope = " AND project_id=$2"; params.push(input.projectId);
  }
  const sessions = (await input.pool.query(`SELECT s.id,s.title,s.provider,s.state,s.project_id,s.created_at,s.last_active_at,s.model,s.parent_session_id,COALESCE(p.display_name,p.name,'Home') AS project_name FROM agent_sessions s LEFT JOIN floq_projects p ON p.id=s.project_id AND p.user_id=s.user_id WHERE s.user_id=$1 AND s.archived_at IS NULL${scope.replaceAll("project_id", "s.project_id")} ORDER BY s.created_at DESC LIMIT 500`, params)).rows;
  const summaries = await input.manager.list(input.userId, input.orgId);
  const summaryById = new Map<string, SessionSummary>(summaries.map((s) => [s.id, s]));
  const sources = input.manager.usageTranscriptSources(input.userId);
  const sourceIds = new Set(sources.map((s) => s.sessionId));
  output.coverage.sessionsScanned = sources.length;
  output.coverage.sessionsWithoutUsage = Math.max(0, sessions.length - sourceIds.size);
  let pendingItems: UsageTurn[] = [];
  const grouped = new Map<string, { provider: string; model: string; turns: UsageTurn[]; sessionIds: Set<string> }>();
  const sessionTurnSets = new Map<string, UsageTurn[]>(), sessionMeta = new Map<string, any>();
  for (const source of sources) {
    const session = sessions.find((s: any) => s.id === source.sessionId);
    if (!session) continue;
    const parsed = incrementalTurns(source);
    if (!parsed) { output.coverage.sessionsWithoutUsage++; continue; }
    const all = parsed.map((turn)=>turn.model === "unknown" && typeof session.model === "string" ? { ...turn, model: session.model } : turn);
    const turns = all.filter((t) => { const at = Date.parse(t.at); return at >= previousFromMs && at < toMs; });
    if (!turns.length) continue;
    const sessionTurns = turns.filter((t) => Date.parse(t.at) >= fromMs);
    pendingItems.push(...turns);
    sessionTurnSets.set(source.sessionId, sessionTurns); sessionMeta.set(source.sessionId, { session, provider: source.provider });
    for (const turn of sessionTurns) {
      const model = turn.model === "unknown" ? String(session.model || "unknown") : turn.model;
      const key = `${source.provider}:${model}`;
      const entry: { provider: string; model: string; turns: UsageTurn[]; sessionIds: Set<string> } = grouped.get(key) ?? { provider: source.provider, model, turns: [], sessionIds: new Set<string>() };
      entry.turns.push(turn); entry.sessionIds.add(source.sessionId); grouped.set(key, entry);
    }
  }
  const summarize = (turns: UsageTurn[]) => ({ totalTokens: turns.reduce((s,t)=>s+t.inputTokens+t.outputTokens+t.cacheReadTokens+t.cacheWriteTokens,0), estCostUsd: roundCost(turns.reduce((s,t)=>s+costOfTurn(t),0)), turns: turns.filter((t)=>t.assistantTurn !== false).length });
  const thisTurns = pendingItems.filter((t) => Date.parse(t.at) >= fromMs && Date.parse(t.at) < toMs);
  const prevTurns = pendingItems.filter((t) => Date.parse(t.at) >= previousFromMs && Date.parse(t.at) < fromMs);
  output.previous = summarize(prevTurns);
  const stats = summarize(thisTurns), inputTokens=thisTurns.reduce((s,t)=>s+t.inputTokens,0), outputTokens=thisTurns.reduce((s,t)=>s+t.outputTokens,0), cacheReadTokens=thisTurns.reduce((s,t)=>s+t.cacheReadTokens,0), cacheWriteTokens=thisTurns.reduce((s,t)=>s+t.cacheWriteTokens,0);
  Object.assign(output.totals, stats, { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens: stats.totalTokens, cacheHitRate: inputTokens+cacheReadTokens+cacheWriteTokens ? cacheReadTokens/(inputTokens+cacheReadTokens+cacheWriteTokens) : 0, cacheSavingsUsd: roundCost(thisTurns.reduce((s,t)=>s+cacheSavingsOfTurn(t),0)), toolCalls:thisTurns.reduce((s,t)=>s+t.toolCalls,0), toolErrors:thisTurns.reduce((s,t)=>s+t.toolErrors,0), sessionsActive:new Set(sources.filter((s)=>incrementalTurns(s)?.some((t)=>Date.parse(t.at)>=fromMs&&Date.parse(t.at)<toMs)).map((s)=>s.sessionId)).size });
  for (const [key, entry] of grouped) {
    const turns=entry.turns, totals=summarize(turns), byInput=turns.reduce((s,t)=>s+t.inputTokens,0), byOutput=turns.reduce((s,t)=>s+t.outputTokens,0), byRead=turns.reduce((s,t)=>s+t.cacheReadTokens,0), byWrite=turns.reduce((s,t)=>s+t.cacheWriteTokens,0);
    output.byModel.push({provider:entry.provider,model:entry.model,inputTokens:byInput,outputTokens:byOutput,cacheReadTokens:byRead,cacheWriteTokens:byWrite,totalTokens:totals.totalTokens,estCostUsd:totals.estCostUsd,turns:totals.turns});
  }
  output.byModel.sort((a:any,b:any)=>b.totalTokens-a.totalTokens);
  const series = new Map<string, any>(), projects = new Map<string, any>();
  for (const [sessionId, turns] of sessionTurnSets) {
    const meta = sessionMeta.get(sessionId), projectId = meta.session.project_id == null ? null : String(meta.session.project_id);
    const projectKey = projectId ?? "__home__";
    const project = projects.get(projectKey) ?? { projectId, projectName: String(meta.session.project_name ?? "Home"), totalTokens: 0, estCostUsd: 0, sessions: new Set<string>() };
    project.sessions.add(sessionId);
    for (const turn of turns) {
      const tokens = turn.inputTokens + turn.outputTokens + turn.cacheReadTokens + turn.cacheWriteTokens;
      project.totalTokens += tokens; project.estCostUsd += costOfTurn(turn);
      const date = new Date(Date.parse(turn.at));
      if (!Number.isFinite(date.getTime())) continue;
      if (bucket === "hour") date.setUTCMinutes(0, 0, 0); else date.setUTCHours(0, 0, 0, 0);
      const stamp = date.toISOString(), point = series.get(stamp) ?? { t: stamp, byProvider: {} };
      const provider = meta.provider, providerPoint = point.byProvider[provider] ?? { tokens: 0, costUsd: 0 };
      providerPoint.tokens += tokens; providerPoint.costUsd += costOfTurn(turn); point.byProvider[provider] = providerPoint; series.set(stamp, point);
    }
    projects.set(projectKey, project);
  }
  output.series = [...series.values()].sort((a,b)=>a.t.localeCompare(b.t)).map((point)=>({ ...point, byProvider: Object.fromEntries(Object.entries(point.byProvider).map(([key, value]: [string, any])=>[key,{tokens:value.tokens,costUsd:roundCost(value.costUsd)}])) }));
  output.byProject = [...projects.values()].map((project)=>({ ...project, estCostUsd:roundCost(project.estCostUsd), sessions:project.sessions.size })).sort((a,b)=>b.totalTokens-a.totalTokens);
  const toolCounts = new Map<string, { calls: number; errors: number }>();
  for (const turn of thisTurns) {
    for (const name of turn.toolNames ?? []) { const entry = toolCounts.get(name) ?? { calls: 0, errors: 0 }; entry.calls++; toolCounts.set(name, entry); }
    if (turn.toolErrors && !turn.toolNames?.length) { const entry = toolCounts.get("unknown") ?? { calls: 0, errors: 0 }; entry.errors += turn.toolErrors; toolCounts.set("unknown", entry); }
  }
  output.tools = [...toolCounts].map(([name, counts])=>({name,...counts})).sort((a,b)=>b.calls-a.calls).slice(0,12);
  for (const row of sessions) {
    const summary=summaryById.get(String(row.id));
    const times = sessionTurnSets.get(String(row.id)) ?? [];
    const sums=summarize(times);
    if (sums.turns || times.some((t)=>t.toolCalls)) output.topSessions.push({sessionId:String(row.id),title:String(summary?.title??row.title),provider:String(row.provider),model:String(row.model??times.at(-1)?.model??"unknown"),projectId:row.project_id??null,state:row.state,totalTokens:sums.totalTokens,estCostUsd:sums.estCostUsd,turns:sums.turns,toolCalls:times.reduce((s,t)=>s+t.toolCalls,0),lastActivityAt:String(row.last_active_at)});
  }
  output.topSessions.sort((a:any,b:any)=>b.totalTokens-a.totalTokens); output.topSessions=output.topSessions.slice(0,10);
  const states = await input.pool.query(`SELECT state,count(*)::int AS n FROM agent_sessions WHERE user_id=$1 AND archived_at IS NULL${scope} GROUP BY state`, params);
  for (const r of states.rows) { const state = String(r.state); if (state in output.ops.agents) output.ops.agents[state] = Number(r.n); output.ops.agents.total += Number(r.n); }
  output.ops.createdInRange = Number((await input.pool.query(`SELECT count(*)::int n FROM agent_sessions WHERE user_id=$1 AND created_at >= $${params.length+1} AND created_at < $${params.length+2}${scope}`, [...params,from,to])).rows[0]?.n??0);
  output.ops.failedInRange = Number((await input.pool.query(`SELECT count(*)::int n FROM agent_sessions WHERE user_id=$1 AND state='failed' AND last_active_at >= $${params.length+1} AND last_active_at < $${params.length+2}${scope}`, [...params,from,to])).rows[0]?.n??0);
  output.ops.subagents = { awake: sessions.filter((s:any)=>s.parent_session_id && s.state==='running').length, total:sessions.filter((s:any)=>s.parent_session_id).length };
  try {
    const d = await input.pool.query("SELECT count(*) FILTER (WHERE status='pending')::int pending,count(*) FILTER (WHERE status='answered' AND decided_at >= $2 AND decided_at < $3)::int answered, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (decided_at-created_at))) FILTER (WHERE status='answered' AND decided_at >= $2 AND decided_at < $3) median FROM agent_decisions WHERE user_id=$1", [input.userId,from,to]);
    const row=d.rows[0]; output.ops.decisions={pending:Number(row.pending),answeredInRange:Number(row.answered),medianAnswerSeconds:row.median==null?null:Number(row.median)};
  } catch { /* installations before decisions migration */ }
  try {
    const a=await input.pool.query("SELECT count(*) FILTER (WHERE status='pending')::int pending,count(*) FILTER (WHERE status IN ('granted','consumed') AND decided_at >= $2 AND decided_at < $3)::int granted,count(*) FILTER (WHERE status='denied' AND decided_at >= $2 AND decided_at < $3)::int denied, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (decided_at-created_at))) FILTER (WHERE status IN ('granted','consumed','denied') AND decided_at >= $2 AND decided_at < $3) median FROM agent_approvals WHERE user_id=$1", [input.userId,from,to]);
    const row=a.rows[0]; output.ops.approvals={pending:Number(row.pending),grantedInRange:Number(row.granted),deniedInRange:Number(row.denied),medianAnswerSeconds:row.median==null?null:Number(row.median)};
  } catch { /* installations before approvals migration */ }
  responseCache.set(cacheKey,{at:Date.now(),value:output});
  while (responseCache.size > 1_000) responseCache.delete(responseCache.keys().next().value!);
  return output;
}

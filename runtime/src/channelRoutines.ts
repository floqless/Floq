import { randomUUID } from "node:crypto";
import type pg from "pg";
import { HttpError, notFound } from "./errors.js";
import { log } from "./logger.js";
import { checkSchedule } from "./automations.js";
import { nextRun, planAutomationTick, ScheduleError, upcomingRuns, type CatchUp, type Schedule } from "./scheduleMath.js";

type ThreadCreator = {
  create(userId: string, channelId: string, input: { title: string; body: string; targetId?: string }, createdBy?: string, routineId?: string | null): Promise<{ thread: unknown }>;
  createRoutineOccurrence(client: Pick<pg.PoolClient, "query">, userId: string, channelId: string, input: { title: string; body: string; targetId?: string }, routineId: string): Promise<{ dispatch(): Promise<void> }>;
  tick(now?: Date): Promise<number>;
};
type RoutineRow = {
  id: string; channel_id: string; user_id: string; title: string; instructions: string; enabled: boolean;
  schedule: Schedule | string; catch_up: string; target_session_id: string | null; next_run_at: Date | string | null;
  last_run_at: Date | string | null; last_status: string | null; run_count: number; created_at: Date | string; updated_at: Date | string;
  owner_session_id: string | null; project_id: string | null;
};
const iso = (v: Date | string | null) => v == null ? null : new Date(v).toISOString();
const scheduleOf = (row: RoutineRow): Schedule => typeof row.schedule === "string" ? JSON.parse(row.schedule) as Schedule : row.schedule;

function fieldError(field: string, message: string): HttpError {
  return new HttpError(400, `invalid_${field.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)}`, message, { field });
}
function cleanTitle(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw fieldError("title", "title is required");
  const title = value.replace(/\s+/g, " ").trim();
  if (title.length > 160) throw fieldError("title", "title must be 160 characters or fewer");
  return title;
}
function cleanInstructions(value: unknown): string {
  if (typeof value !== "string") throw fieldError("instructions", "instructions must be text");
  if (value.length > 20_000) throw fieldError("instructions", "instructions must be 20000 characters or fewer");
  return value.trim();
}
export function checkRoutineCatchUp(value: unknown): CatchUp {
  if (value !== "skip" && value !== "once") throw fieldError("catchUp", "catchUp must be skip or once");
  return value;
}
function cleanEnabled(value: unknown): boolean {
  if (typeof value !== "boolean") throw fieldError("enabled", "enabled must be true or false");
  return value;
}
function cleanTarget(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw fieldError("targetId", "targetId must be an agent UUID or null");
  return value;
}
function present(row: RoutineRow, now: Date) {
  let upcoming: string[] = [];
  if (row.enabled) { try { upcoming = upcomingRuns(scheduleOf(row), now, 5).map((d) => d.toISOString()); } catch { /* malformed legacy schedule */ } }
  return {
    id: row.id, channelId: row.channel_id, title: row.title, instructions: row.instructions, enabled: row.enabled,
    schedule: scheduleOf(row), catchUp: row.catch_up, targetId: row.target_session_id, nextRunAt: iso(row.next_run_at),
    lastRunAt: iso(row.last_run_at), lastStatus: row.last_status, runCount: row.run_count,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), upcoming,
  };
}

export function routinePreview(rawSchedule: unknown, now = new Date()): { upcoming: string[] } {
  const schedule = checkSchedule(rawSchedule, now);
  return { upcoming: upcomingRuns(schedule, now, 5).map((d) => d.toISOString()) };
}

/** Channel scoped routines. Every lookup joins the owning channel to keep records user scoped. */
export class ChannelRoutines {
  constructor(private readonly pool: pg.Pool, private readonly threads: ThreadCreator) {}

  async list(userId: string, channelId: string, now = new Date()) {
    await this.channel(userId, channelId);
    const result = await this.pool.query("SELECT r.*, c.user_id,c.owner_session_id,c.project_id FROM floq_channel_routines r JOIN floq_channels c ON c.id=r.channel_id WHERE r.channel_id=$1 ORDER BY r.created_at", [channelId]);
    return { routines: (result.rows as RoutineRow[]).map((row) => present(row, now)) };
  }

  async create(userId: string, channelId: string, input: Record<string, unknown>, now = new Date()) {
    const channel = await this.channel(userId, channelId);
    const title = cleanTitle(input.title);
    const instructions = cleanInstructions(input.instructions ?? "");
    const enabled = input.enabled === undefined ? true : cleanEnabled(input.enabled);
    const schedule = checkSchedule(input.schedule, now);
    const catchUp = input.catchUp === undefined ? "once" : checkRoutineCatchUp(input.catchUp);
    const targetId = cleanTarget(input.targetId);
    if (targetId) await this.requireMember(channelId, userId, targetId);
    const id = randomUUID();
    const result = await this.pool.query(
      "INSERT INTO floq_channel_routines(id,channel_id,title,instructions,enabled,schedule,catch_up,target_session_id,next_run_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) RETURNING *",
      [id, channelId, title, instructions, enabled, JSON.stringify(schedule), catchUp, targetId, enabled ? nextRun(schedule, now)?.toISOString() ?? null : null],
    );
    return { routine: present({ ...(result.rows[0] as RoutineRow), user_id: userId, owner_session_id: channel.owner_session_id, project_id: channel.project_id }, now) };
  }

  async update(userId: string, channelId: string, routineId: string, input: Record<string, unknown>, now = new Date()) {
    const before = await this.row(userId, channelId, routineId);
    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown, cast = "") => { values.push(value); sets.push(`${column}=$${values.length}${cast}`); };
    const schedule = input.schedule === undefined ? scheduleOf(before) : checkSchedule(input.schedule, now);
    const enabled = input.enabled === undefined ? before.enabled : cleanEnabled(input.enabled);
    if (input.title !== undefined) set("title", cleanTitle(input.title));
    if (input.instructions !== undefined) set("instructions", cleanInstructions(input.instructions));
    if (input.schedule !== undefined) set("schedule", JSON.stringify(schedule), "::jsonb");
    if (input.catchUp !== undefined) set("catch_up", checkRoutineCatchUp(input.catchUp));
    if (input.targetId !== undefined) {
      const target = cleanTarget(input.targetId);
      if (target) await this.requireMember(channelId, userId, target);
      set("target_session_id", target);
    }
    const reschedule = input.schedule !== undefined || input.enabled !== undefined && enabled !== before.enabled;
    if (input.enabled !== undefined) set("enabled", enabled);
    if (reschedule) set("next_run_at", enabled ? nextRun(schedule, now)?.toISOString() ?? null : null);
    if (sets.length) {
      values.push(routineId, channelId);
      await this.pool.query(`UPDATE floq_channel_routines SET ${sets.join(",")},updated_at=now() WHERE id=$${values.length - 1} AND channel_id=$${values.length}`, values);
    }
    return { routine: present(await this.row(userId, channelId, routineId), now) };
  }

  async remove(userId: string, channelId: string, routineId: string) {
    await this.row(userId, channelId, routineId);
    await this.pool.query("DELETE FROM floq_channel_routines WHERE id=$1 AND channel_id=$2", [routineId, channelId]);
  }

  async runNow(userId: string, channelId: string, routineId: string, now = new Date()) {
    const row = await this.row(userId, channelId, routineId);
    const thread = await this.fire(row, now, "manual", now);
    return { thread };
  }

  private async channel(userId: string, channelId: string) {
    const result = await this.pool.query("SELECT id,user_id,owner_session_id,project_id FROM floq_channels WHERE id=$1 AND user_id=$2", [channelId, userId]);
    if (!result.rows[0]) throw notFound("Channel not found");
    return result.rows[0] as { id: string; user_id: string; owner_session_id: string | null; project_id: string | null };
  }
  private async requireMember(channelId: string, userId: string, targetId: string) {
    const result = await this.pool.query("SELECT 1 FROM floq_channel_members m JOIN agent_sessions s ON s.id=m.session_id WHERE m.channel_id=$1 AND s.user_id=$2 AND s.id=$3 AND s.archived_at IS NULL", [channelId, userId, targetId]);
    if (!result.rows[0]) throw fieldError("targetId", "targetId must be an active member of this channel");
  }
  private async row(userId: string, channelId: string, routineId: string): Promise<RoutineRow> {
    if (!/^[0-9a-f-]{36}$/i.test(routineId)) throw notFound("Routine not found");
    const result = await this.pool.query("SELECT r.*,c.user_id,c.owner_session_id,c.project_id FROM floq_channel_routines r JOIN floq_channels c ON c.id=r.channel_id WHERE r.id=$1 AND r.channel_id=$2 AND c.user_id=$3", [routineId, channelId, userId]);
    if (!result.rows[0]) throw notFound("Routine not found");
    return result.rows[0] as RoutineRow;
  }
  private async fire(row: RoutineRow, now: Date, status: string, labelAt: Date) {
    const tz = scheduleOf(row).kind === "recurring" ? (scheduleOf(row) as Extract<Schedule, { kind: "recurring" }>).timezone : Intl.DateTimeFormat().resolvedOptions().timeZone;
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(labelAt);
    const created = await this.threads.create(row.user_id, row.channel_id, {
      title: `${row.title} - ${date}`.slice(0, 200), body: row.instructions,
      ...(row.target_session_id ? { targetId: row.target_session_id } : {}),
    }, "routine", row.id);
    await this.pool.query("UPDATE floq_channel_routines SET last_run_at=$2,last_status=$3,run_count=run_count+1,updated_at=now() WHERE id=$1", [row.id, now.toISOString(), status]);
    return created.thread;
  }

  /** Atomically records each occurrence's thread, first message, schedule advance, and run history. */
  async tickDue(now: Date, limit = 50): Promise<number> {
    let fired = 0;
    for (let i = 0; i < limit; i++) {
      const client = await this.pool.connect();
      let dispatch: (() => Promise<void>) | null = null;
      let stopAfterFailure = false;
      try {
        await client.query("BEGIN");
        const due = (await client.query("SELECT r.*,c.user_id,c.owner_session_id,c.project_id FROM floq_channel_routines r JOIN floq_channels c ON c.id=r.channel_id WHERE r.enabled AND r.next_run_at IS NOT NULL AND r.next_run_at<=$1 AND c.archived_at IS NULL ORDER BY r.next_run_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED", [now.toISOString()])).rows[0] as RoutineRow | undefined;
        if (!due) { await client.query("ROLLBACK"); break; }
        try {
          const schedule = scheduleOf(due);
          const plan = planAutomationTick({ enabled: due.enabled, schedule, nextRunAt: due.next_run_at === null ? null : new Date(due.next_run_at), catchUp: due.catch_up as CatchUp, now });
          if (plan.action === "wait") { await client.query("ROLLBACK"); break; }
          if (plan.action === "skip") await client.query("UPDATE floq_channel_routines SET last_status='skipped',updated_at=now() WHERE id=$1", [due.id]);
          else {
            const labelAt = plan.missed ? now : new Date(due.next_run_at!);
            const timezone = schedule.kind === "recurring" ? schedule.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone;
            const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(labelAt);
            const created = await this.threads.createRoutineOccurrence(client, due.user_id, due.channel_id, {
              title: `${due.title} - ${localDate}`.slice(0, 200), body: due.instructions,
              ...(due.target_session_id ? { targetId: due.target_session_id } : {}),
            }, due.id);
            dispatch = created.dispatch;
            await client.query("UPDATE floq_channel_routines SET next_run_at=$2,last_run_at=$3,last_status=$4,run_count=run_count+1,updated_at=now() WHERE id=$1", [due.id, plan.nextRunAt?.toISOString() ?? null, now.toISOString(), plan.missed ? "caught_up" : "ok"]);
          }
          if (plan.action === "skip") await client.query("UPDATE floq_channel_routines SET next_run_at=$2,updated_at=now() WHERE id=$1", [due.id, plan.nextRunAt?.toISOString() ?? null]);
          await client.query("COMMIT");
          if (dispatch) fired++;
        } catch (error) {
          dispatch = null;
          await client.query("ROLLBACK").catch(() => undefined);
          log.warn("channel_routine.tick_failed", { routineId: due.id, error: String(error).slice(0, 160) });
          const errorStatus = ("error: " + (error instanceof Error ? error.message : String(error))).slice(0, 200);
          if (error instanceof ScheduleError) await this.pool.query("UPDATE floq_channel_routines SET next_run_at=NULL,last_status=$2,updated_at=now() WHERE id=$1", [due.id, errorStatus]);
          else await this.pool.query("UPDATE floq_channel_routines SET last_status=$2,updated_at=now() WHERE id=$1", [due.id, errorStatus]);
          stopAfterFailure = true;
        }
      } finally { client.release(); }
      if (dispatch) await dispatch().catch((error) => log.warn("channel_routine.dispatch_failed", { error: String(error).slice(0, 160) }));
      if (stopAfterFailure) break;
    }
    return fired;
  }
}

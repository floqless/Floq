import type pg from "pg";
import { log } from "./logger.js";
import type { ChannelRoutines } from "./channelRoutines.js";

type ThreadTick = { tick(now?: Date): Promise<number> };
export const SCHEDULER_LOCK_KEY = 7_421_903_001;
export const TICK_MS = 30_000;

/** Replaces legacy task dispatch and automation ticking with channel routine and scheduled thread ticks. */
export class TaskScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;

  constructor(
    private readonly pool: pg.Pool,
    private readonly routines: ChannelRoutines,
    private readonly threads: ThreadTick,
    private readonly options: { intervalMs?: number; firstDelayMs?: number; now?: () => Date } = {},
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(this.options.firstDelayMs ?? 5_000);
  }
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private schedule(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.tick().catch((error) => log.warn("channel_scheduler.tick_failed", { error: String(error).slice(0, 160) })).finally(() => this.schedule(this.options.intervalMs ?? TICK_MS));
    }, ms);
    this.timer.unref?.();
  }
  async tick(now: Date = this.options.now?.() ?? new Date()): Promise<{ routines: number; threads: number } | null> {
    if (this.running) return null;
    this.running = true;
    let client: pg.PoolClient | null = null;
    try {
      client = await this.pool.connect();
      const got = await client.query("SELECT pg_try_advisory_lock($1) AS ok", [SCHEDULER_LOCK_KEY]);
      if (!got.rows[0]?.ok) return null;
      try {
        // Keep routine and run_at work serialized across runtime instances.
        const routines = await this.routines.tickDue(now);
        const threads = await this.threads.tick(now);
        return { routines, threads };
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [SCHEDULER_LOCK_KEY]).catch(() => undefined);
      }
    } finally {
      client?.release();
      this.running = false;
    }
  }
}

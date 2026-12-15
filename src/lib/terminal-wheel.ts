/** Pure wheel-routing and mouse-report helpers for SessionTerminal and SessionMirror. */

export type MouseTrackingMode = "none" | "x10" | "vt200" | "drag" | "any";
export type MouseEncoding = "default" | "sgr" | "sgr_pixels";
export type TerminalWheelRoute = "native" | "scrollback" | "mouse" | "alt-keys";

export interface TerminalWheelEvent {
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface WheelAccumulator {
  rest: number;
}

export const TERMINAL_WHEEL_PIXEL_STEP = 24;
export const TERMINAL_WHEEL_MAX_STEPS = 10;

export function createWheelAccumulator(): WheelAccumulator {
  return { rest: 0 };
}

/**
 * Converts a wheel event into signed integer scroll steps, accumulating fractional trackpad deltas
 * across events instead of dropping them. Reversing direction discards stale leftover remainder.
 */
export function consumeWheelSteps(
  acc: WheelAccumulator,
  event: Pick<TerminalWheelEvent, "deltaY" | "deltaMode">,
  rows: number,
  pixelStep = TERMINAL_WHEEL_PIXEL_STEP,
  maxSteps = TERMINAL_WHEEL_MAX_STEPS,
): number {
  const { deltaY, deltaMode } = event;
  if (!deltaY || !Number.isFinite(deltaY)) return 0;
  const delta = deltaMode === 1 ? deltaY : deltaMode === 2 ? deltaY * Math.max(1, rows) : deltaY / Math.max(1, pixelStep);
  if (!Number.isFinite(delta) || delta === 0) return 0;
  if (acc.rest !== 0 && (delta > 0) !== (acc.rest > 0)) acc.rest = 0;
  acc.rest += delta;
  const steps = Math.trunc(acc.rest);
  if (!steps) return 0;
  acc.rest -= steps;
  return Math.max(-maxSteps, Math.min(maxSteps, steps));
}

export function routeTerminalWheel(opts: {
  bufferType: "normal" | "alternate";
  mouseTrackingMode: MouseTrackingMode;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}): TerminalWheelRoute | "ignore" {
  if (opts.ctrlKey || opts.metaKey) return "native";
  if (opts.mouseTrackingMode === "none" && opts.bufferType === "normal") return "native";
  if (opts.shiftKey) return opts.bufferType === "normal" ? "scrollback" : "ignore";
  if (opts.mouseTrackingMode !== "none") return opts.mouseTrackingMode === "x10" ? "ignore" : "mouse";
  return "alt-keys";
}

export function applyMouseEncodingMode(current: MouseEncoding, code: number, enable: boolean): MouseEncoding {
  if (code === 1006) return enable ? "sgr" : current === "sgr" ? "default" : current;
  if (code === 1016) return enable ? "sgr_pixels" : current === "sgr_pixels" ? "default" : current;
  return current;
}

export function cellFromPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  cols: number,
  rows: number,
): [number, number] | null {
  if (rect.width <= 0 || rect.height <= 0 || cols <= 0 || rows <= 0) return null;
  const col = Math.min(cols, Math.max(1, Math.floor(((clientX - rect.left) / rect.width) * cols) + 1));
  const row = Math.min(rows, Math.max(1, Math.floor(((clientY - rect.top) / rect.height) * rows) + 1));
  return [col, row];
}

export function pixelsFromPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): [number, number] | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = Math.min(Math.max(1, Math.floor(clientX - rect.left) + 1), Math.max(1, Math.floor(rect.width)));
  const y = Math.min(Math.max(1, Math.floor(clientY - rect.top) + 1), Math.max(1, Math.floor(rect.height)));
  return [x, y];
}

function mouseModifierBits(mods: { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean }): number {
  return (mods.shiftKey ? 4 : 0) + (mods.altKey ? 8 : 0) + (mods.ctrlKey ? 16 : 0);
}

export function sgrMouseReport(
  button: number,
  col: number,
  row: number,
  release: boolean,
  mods: { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean },
): string {
  const code = button + mouseModifierBits(mods);
  return `\x1b[<${code};${col};${row}${release ? "m" : "M"}`;
}

export function x10MouseReport(
  button: number,
  col: number,
  row: number,
  mods: { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean },
): string | null {
  const cb = button + mouseModifierBits(mods) + 32;
  const cx = col + 32;
  const cy = row + 32;
  if (cb > 255 || cx > 255 || cy > 255) return null;
  return `\x1b[M${String.fromCharCode(cb, cx, cy)}`;
}

export function mouseWheelReport(opts: {
  encoding: MouseEncoding;
  up: boolean;
  col: number;
  row: number;
  x?: number;
  y?: number;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
}): string | null {
  const button = opts.up ? 64 : 65;
  if (opts.encoding === "sgr") return sgrMouseReport(button, opts.col, opts.row, false, opts);
  if (opts.encoding === "sgr_pixels") return sgrMouseReport(button, opts.x ?? opts.col, opts.y ?? opts.row, false, opts);
  return x10MouseReport(button, opts.col, opts.row, opts);
}

export function altWheelSequence(up: boolean, applicationCursorKeys: boolean): string {
  return `\x1b${applicationCursorKeys ? "O" : "["}${up ? "A" : "B"}`;
}

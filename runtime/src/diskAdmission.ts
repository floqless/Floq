import { readFileSync } from "node:fs";

const GiB = 1024 ** 3;
export const HOST_FREE_SPACE_FILE = "/run/floq/host-disk-space.json";
export const HOST_FREE_SPACE_MAX_AGE_MS = 5 * 60_000;
export const DISK_SPACE_HYSTERESIS_BYTES = GiB;

export interface DiskSpaceLimits {
  warnBytes: number;
  refuseBytes: number;
  criticalBytes: number;
  reserveBytes: number;
}

export const DEFAULT_DISK_SPACE_LIMITS: DiskSpaceLimits = {
  warnBytes: 10 * GiB,
  refuseBytes: 5 * GiB,
  criticalBytes: 2 * GiB,
  reserveBytes: GiB,
};

export type DiskSpaceLevel = "unknown" | "ok" | "warning" | "refuse" | "critical";

export interface DiskSpaceAssessment {
  level: DiskSpaceLevel;
  freeBytes: number | null;
  thresholdBytes: number | null;
}

/** Unknown measurements are intentionally non-blocking; when both are available, use the tighter host/filesystem value. */
export function assessDiskSpace(filesystemFreeBytes: number | null, hostFreeBytes: number | null = null, limits: DiskSpaceLimits = DEFAULT_DISK_SPACE_LIMITS): DiskSpaceAssessment {
  const readings = [filesystemFreeBytes, hostFreeBytes].filter((value): value is number => value !== null && Number.isFinite(value) && value >= 0);
  if (readings.length === 0) return { level: "unknown", freeBytes: null, thresholdBytes: null };
  const freeBytes = Math.min(...readings);
  if (freeBytes < limits.criticalBytes || freeBytes < limits.reserveBytes) return { level: "critical", freeBytes, thresholdBytes: Math.max(limits.criticalBytes, limits.reserveBytes) };
  if (freeBytes < limits.refuseBytes) return { level: "refuse", freeBytes, thresholdBytes: limits.refuseBytes };
  if (freeBytes < limits.warnBytes) return { level: "warning", freeBytes, thresholdBytes: limits.warnBytes };
  return { level: "ok", freeBytes, thresholdBytes: null };
}

export function validateDiskSpaceLimits(limits: DiskSpaceLimits): void {
  if (limits.warnBytes < limits.refuseBytes) throw new Error("FLOQ_DISK_WARN_BYTES must be greater than or equal to FLOQ_DISK_REFUSE_BYTES");
  if (limits.refuseBytes < limits.criticalBytes) throw new Error("FLOQ_DISK_REFUSE_BYTES must be greater than or equal to FLOQ_DISK_CRITICAL_BYTES");
  if (limits.criticalBytes < limits.reserveBytes) throw new Error("FLOQ_DISK_CRITICAL_BYTES must be greater than or equal to FLOQ_DISK_RESERVE_BYTES");
}

/** Host telemetry is atomically refreshed by the desktop app as {freeBytes, timestamp} (timestamp is epoch milliseconds). */
export function readHostFreeBytes(path = HOST_FREE_SPACE_FILE, now = Date.now()): number | null {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as { freeBytes?: unknown; timestamp?: unknown };
    if (typeof value.freeBytes !== "number" || !Number.isFinite(value.freeBytes) || value.freeBytes < 0) return null;
    if (typeof value.timestamp !== "number" || !Number.isFinite(value.timestamp) || value.timestamp > now + 30_000 || now - value.timestamp > HOST_FREE_SPACE_MAX_AGE_MS) return null;
    return value.freeBytes;
  } catch { return null; }
}

/** Moving back to a safer level needs one extra GiB beyond the boundary that caused the previous level. */
export function applyDiskSpaceHysteresis(previous: DiskSpaceLevel, current: DiskSpaceAssessment, limits: DiskSpaceLimits, hysteresis = DISK_SPACE_HYSTERESIS_BYTES): DiskSpaceAssessment {
  if (current.freeBytes === null || current.level === "unknown") return current;
  const rank: Record<DiskSpaceLevel, number> = { unknown: -1, ok: 0, warning: 1, refuse: 2, critical: 3 };
  // Hysteresis delays recovery only. Worsening readings must take effect immediately.
  if (rank[current.level] >= rank[previous]) return current;
  const recoveryBoundary = previous === "critical" ? limits.criticalBytes + hysteresis
    : previous === "refuse" ? limits.refuseBytes + hysteresis
      : previous === "warning" ? limits.warnBytes + hysteresis : null;
  if (recoveryBoundary !== null && current.freeBytes < recoveryBoundary) {
    return { level: previous, freeBytes: current.freeBytes, thresholdBytes: recoveryBoundary };
  }
  return current;
}

/**
 * Size and room of the home's disk. In WSL and Docker Desktop the Linux disk is a file that may claim far more room than the computer's
 * drive has left; the drive is then the real limit, so the room is what the drive has and the size is what is used plus that.
 */
export function usableDisk(st: { blocks: number; bfree: number; bavail: number; bsize: number }, hostFreeBytes: number | null): { totalBytes: number; freeBytes: number } {
  const totalBytes = st.blocks * st.bsize;
  const freeBytes = st.bavail * st.bsize;
  if (hostFreeBytes === null || hostFreeBytes >= freeBytes) return { totalBytes, freeBytes };
  return { totalBytes: Math.max(1, (st.blocks - st.bfree) * st.bsize + hostFreeBytes), freeBytes: hostFreeBytes };
}

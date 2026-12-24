const GiB = 1024 ** 3;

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

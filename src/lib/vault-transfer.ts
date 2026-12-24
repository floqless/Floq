/**
 * Pure validation, error mapping, selection and summary helpers for encrypted vault export/import (.floqvault).
 * Zero React/DOM/Node dependencies so both the UI and `node --test` scripts can import it directly.
 */

import type { VaultExportFile, VaultImportConflict, VaultImportItemStatus, VaultImportPreviewItem } from "./runtime/types.ts";

export const VAULT_EXPORT_FORMAT = "floq-vault-export";
export const VAULT_EXPORT_VERSION = 1;
export const VAULT_EXPORT_EXTENSION = ".floqvault";
export const VAULT_EXPORT_MAX_BYTES = 4 * 1024 * 1024;
export const VAULT_PASSPHRASE_MIN = 12;
export const VAULT_PASSPHRASE_MAX = 1024;

export const VAULT_ERROR_MESSAGES: Record<string, string> = {
  vault_locked: "Your vault is locked. Enter your Floq password to continue.",
  invalid_passphrase: `Use a passphrase between ${VAULT_PASSPHRASE_MIN} and ${VAULT_PASSPHRASE_MAX} characters.`,
  import_unreadable: "Could not read this file. Check the passphrase or make sure the file is not damaged.",
  import_unsupported: "This file format or version is not supported.",
  import_too_large: "This file is too large. Vault exports can be at most 4 MB.",
};

/** Maps a runtime contract error code to a user-facing message, falling back to `fallback`. */
export function vaultTransferErrorMessage(code: string | null | undefined, fallback: string): string {
  if (code && Object.prototype.hasOwnProperty.call(VAULT_ERROR_MESSAGES, code)) {
    return VAULT_ERROR_MESSAGES[code];
  }
  return fallback;
}

/** Extracts a RuntimeError-like `code` without importing runtime client modules. */
export function getErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

export function isVaultLockedError(error: unknown): boolean {
  return getErrorCode(error) === "vault_locked";
}

/** Validates a single passphrase length against the contract bounds (12..1024 characters). */
export function validatePassphrase(passphrase: string): string | null {
  const length = passphrase.length;
  if (length < VAULT_PASSPHRASE_MIN) {
    return `Passphrase must be at least ${VAULT_PASSPHRASE_MIN} characters.`;
  }
  if (length > VAULT_PASSPHRASE_MAX) {
    return `Passphrase must be at most ${VAULT_PASSPHRASE_MAX} characters.`;
  }
  return null;
}

export interface PassphrasePairValidation {
  passphraseError: string | null;
  confirmError: string | null;
  valid: boolean;
}

/** Validates passphrase + confirmation for export. */
export function validatePassphrasePair(passphrase: string, confirm: string): PassphrasePairValidation {
  const passphraseError = validatePassphrase(passphrase);
  const confirmError = confirm !== "" && confirm !== passphrase ? "Passphrases do not match." : null;
  const valid = passphraseError === null && confirm === passphrase && confirm.length >= VAULT_PASSPHRASE_MIN;
  return { passphraseError, confirmError, valid };
}

export function isVaultFileExtension(name: string): boolean {
  return name.toLowerCase().endsWith(VAULT_EXPORT_EXTENSION);
}

/** Checks file metadata (extension and byte size) before reading file contents into memory. */
export function validateImportFileMeta(file: { name: string; size: number }): string | null {
  if (!isVaultFileExtension(file.name)) {
    return `Choose a ${VAULT_EXPORT_EXTENSION} file.`;
  }
  if (file.size <= 0) {
    return "This file is empty.";
  }
  if (file.size > VAULT_EXPORT_MAX_BYTES) {
    return VAULT_ERROR_MESSAGES.import_too_large;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface ParsedVaultFile {
  file: VaultExportFile | null;
  error: string | null;
}

/**
 * Parses a .floqvault JSON file locally before sending it to the runtime.
 * Keeps crypto parameter checks to the exact contract format/version/envelope while
 * letting the runtime remain authoritative on decryption and integrity.
 */
export function parseVaultExportJson(text: string): ParsedVaultFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { file: null, error: VAULT_ERROR_MESSAGES.import_unreadable };
  }
  if (!isRecord(raw)) {
    return { file: null, error: VAULT_ERROR_MESSAGES.import_unreadable };
  }
  if (raw.format !== VAULT_EXPORT_FORMAT || raw.version !== VAULT_EXPORT_VERSION) {
    return { file: null, error: VAULT_ERROR_MESSAGES.import_unsupported };
  }
  const { createdAt, count, kdf, cipher, data } = raw;
  if (
    typeof createdAt !== "string" ||
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 0 ||
    !isRecord(kdf) ||
    !isRecord(cipher) ||
    typeof data !== "string"
  ) {
    return { file: null, error: VAULT_ERROR_MESSAGES.import_unreadable };
  }
  return { file: raw as unknown as VaultExportFile, error: null };
}

/** Formats a byte count compactly for display (e.g. "2.4 KB"). */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function defaultExportSelection(secrets: ReadonlyArray<{ name: string }>): string[] {
  return secrets.map((secret) => secret.name);
}

export function defaultImportSelection(items: ReadonlyArray<{ name: string; status: VaultImportItemStatus }>): string[] {
  return items.filter((item) => item.status !== "invalid").map((item) => item.name);
}

export function toggleSelection(selected: ReadonlySet<string>, name: string): Set<string> {
  const next = new Set(selected);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  return next;
}

export function setAllSelection(names: ReadonlyArray<string>, checked: boolean): Set<string> {
  return checked ? new Set(names) : new Set();
}

export interface PreviewSummary {
  total: number;
  newCount: number;
  existsCount: number;
  invalidCount: number;
}

export function summarizePreview(items: ReadonlyArray<{ status: VaultImportItemStatus }>): PreviewSummary {
  let newCount = 0;
  let existsCount = 0;
  let invalidCount = 0;
  for (const item of items) {
    if (item.status === "new") newCount += 1;
    else if (item.status === "exists") existsCount += 1;
    else invalidCount += 1;
  }
  return { total: items.length, newCount, existsCount, invalidCount };
}

export interface ImportPlanSummary {
  selectedNames: string[];
  addCount: number;
  replaceCount: number;
  skipCount: number;
  needsOverwriteConfirm: boolean;
}

/** Computes what importing the selected items will actually add, replace, or skip. */
export function resolveImportPlan(
  items: ReadonlyArray<Pick<VaultImportPreviewItem, "name" | "status">>,
  selected: ReadonlySet<string>,
  onConflict: VaultImportConflict,
): ImportPlanSummary {
  const selectedNames: string[] = [];
  let addCount = 0;
  let replaceCount = 0;
  let skipCount = 0;
  for (const item of items) {
    if (item.status === "invalid" || !selected.has(item.name)) continue;
    selectedNames.push(item.name);
    if (item.status === "new") addCount += 1;
    else if (onConflict === "overwrite") replaceCount += 1;
    else skipCount += 1;
  }
  return {
    selectedNames,
    addCount,
    replaceCount,
    skipCount,
    needsOverwriteConfirm: onConflict === "overwrite" && replaceCount > 0,
  };
}

export function formatImportResultSummary(result: { imported: ReadonlyArray<string>; skipped: ReadonlyArray<string> }): string {
  const importedCount = result.imported.length;
  const skippedCount = result.skipped.length;
  const parts: string[] = [];
  parts.push(importedCount === 1 ? "1 secret imported" : `${importedCount} secrets imported`);
  if (skippedCount > 0) {
    parts.push(`${skippedCount} skipped`);
  }
  return `${parts.join(", ")}.`;
}

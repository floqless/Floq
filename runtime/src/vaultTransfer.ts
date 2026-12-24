import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCallback } from "node:crypto";
import { HttpError } from "./errors.js";

const scrypt = (password: string, salt: Buffer, options: { N: number; r: number; p: number; maxmem: number }) => new Promise<Buffer>((resolve, reject) => {
  scryptCallback(password, salt, 32, options, (error, key) => error ? reject(error) : resolve(key as Buffer));
});
export const VAULT_EXPORT_MAX_BYTES = 4 * 1024 * 1024;
const FORMAT = "floq-vault-export";
const KDF_N = 131072;
const KDF_R = 8;
const KDF_P = 1;
const KDF_MAXMEM = 256 * 1024 * 1024;

export type TransferSecret = { name: string; description: string; expose: "tool" | "env" | null; value: string };
export type VaultExportFile = {
  format: typeof FORMAT; version: 1; createdAt: string; count: number;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  cipher: { name: "aes-256-gcm"; iv: string; tag: string };
  data: string;
};
const failUnreadable = () => new HttpError(400, "import_unreadable", "The vault export could not be read. Check the passphrase and file.");

function b64(value: unknown, bytes?: number): Buffer {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw failUnreadable();
  const out = Buffer.from(value, "base64url");
  if (out.toString("base64url") !== value || (bytes !== undefined && out.length !== bytes)) throw failUnreadable();
  return out;
}
function aad(file: Pick<VaultExportFile, "format" | "version" | "createdAt" | "count" | "kdf" | "cipher">): Buffer {
  return Buffer.from(JSON.stringify([file.format, file.version, file.createdAt, file.count, file.kdf.name, file.kdf.N, file.kdf.r, file.kdf.p, file.kdf.salt, file.cipher.name, file.cipher.iv]), "utf8");
}
function validateHeader(value: unknown): asserts value is VaultExportFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw failUnreadable();
  const f = value as Record<string, any>;
  const exactKeys = (object: Record<string, unknown>, keys: string[]) => Object.keys(object).sort().join(",") === [...keys].sort().join(",");
  if (!exactKeys(f, ["format", "version", "createdAt", "count", "kdf", "cipher", "data"]) || !f.kdf || typeof f.kdf !== "object" || !exactKeys(f.kdf, ["name", "N", "r", "p", "salt"]) || !f.cipher || typeof f.cipher !== "object" || !exactKeys(f.cipher, ["name", "iv", "tag"])) throw failUnreadable();
  if (f.format !== FORMAT || f.version !== 1) throw new HttpError(400, "import_unsupported", "This vault export format or version is not supported.");
  if (!Number.isInteger(f.count) || f.count < 0 || f.count > 100 || typeof f.createdAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(f.createdAt) || !Number.isFinite(Date.parse(f.createdAt))) throw failUnreadable();
  if (!f.kdf || f.kdf.name !== "scrypt" || f.kdf.N !== KDF_N || f.kdf.r !== KDF_R || f.kdf.p !== KDF_P || !f.cipher || f.cipher.name !== "aes-256-gcm") throw new HttpError(400, "import_unsupported", "This vault export encryption parameters are not supported.");
  b64(f.kdf.salt, 16); b64(f.cipher.iv, 12); b64(f.cipher.tag, 16); b64(f.data);
  if (Buffer.byteLength(f.data, "utf8") > Math.ceil(VAULT_EXPORT_MAX_BYTES * 4 / 3) + 8) throw new HttpError(413, "import_too_large", "Vault export file is too large.");
}
function validatePlaintext(value: unknown, count: number): TransferSecret[] {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray((value as any).secrets) || (value as any).secrets.length !== count) throw failUnreadable();
  const seen = new Set<string>();
  for (const item of (value as any).secrets) {
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.name !== "string" || typeof item.description !== "string" || !(item.expose === null || item.expose === "tool" || item.expose === "env") || typeof item.value !== "string" || seen.has(item.name)) throw failUnreadable();
    seen.add(item.name);
  }
  return (value as any).secrets;
}

export function validatePassphrase(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length < 12 || value.length > 1024) throw new HttpError(400, "invalid_passphrase", "Passphrase must be 12 to 1024 characters.");
}

export async function encryptVaultExport(secrets: TransferSecret[], passphrase: string): Promise<VaultExportFile> {
  validatePassphrase(passphrase);
  const createdAt = new Date().toISOString();
  const kdf = { name: "scrypt" as const, N: KDF_N, r: KDF_R, p: KDF_P, salt: randomBytes(16).toString("base64url") };
  const cipherHeader = { name: "aes-256-gcm" as const, iv: randomBytes(12).toString("base64url"), tag: "" };
  const header: Pick<VaultExportFile, "format" | "version" | "createdAt" | "count" | "kdf" | "cipher"> = { format: FORMAT, version: 1, createdAt, count: secrets.length, kdf, cipher: cipherHeader };
  const key = await scrypt(passphrase.normalize("NFC"), b64(kdf.salt), { N: KDF_N, r: KDF_R, p: KDF_P, maxmem: KDF_MAXMEM });
  try {
    const cipher = createCipheriv("aes-256-gcm", key, b64(cipherHeader.iv, 12));
    cipher.setAAD(aad(header));
    const plaintext = Buffer.from(JSON.stringify({ secrets }), "utf8");
    const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    cipherHeader.tag = cipher.getAuthTag().toString("base64url");
    return { ...header, cipher: cipherHeader, data: data.toString("base64url") };
  } finally { key.fill(0); }
}

export async function decryptVaultExport(file: unknown, passphrase: string): Promise<TransferSecret[]> {
  validatePassphrase(passphrase);
  validateHeader(file);
  const key = await scrypt(passphrase.normalize("NFC"), b64(file.kdf.salt), { N: KDF_N, r: KDF_R, p: KDF_P, maxmem: KDF_MAXMEM });
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, b64(file.cipher.iv, 12));
    decipher.setAAD(aad(file)); decipher.setAuthTag(b64(file.cipher.tag, 16));
    const plain = Buffer.concat([decipher.update(b64(file.data)), decipher.final()]);
    return validatePlaintext(JSON.parse(plain.toString("utf8")), file.count);
  } catch { throw failUnreadable(); }
  finally { key.fill(0); }
}

export function validateVaultExportFileSize(file: unknown): void {
  if (Buffer.byteLength(JSON.stringify(file ?? null), "utf8") > VAULT_EXPORT_MAX_BYTES) throw new HttpError(413, "import_too_large", "Vault export file is too large.");
}

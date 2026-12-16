import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const compose = readFileSync(new URL("../docker-compose.local.yml", import.meta.url), "utf8");

test("local compose is a versioned, loopback-only runtime and PostgreSQL stack", () => {
  assert.match(compose, /^name:\s*floq-local\s*$/m);
  assert.match(compose, /image:\s*ghcr\.io\/floqless\/floq-runtime:\$\{FLOQ_VERSION:\?[^}]+\}/);
  assert.match(compose, /127\.0\.0\.1:8787:8787/);
  assert.match(compose, /POSTGRES_PASSWORD:\s*\$\{POSTGRES_PASSWORD:\?[^}]+\}/);
  assert.match(compose, /BETTER_AUTH_SECRET:\s*\$\{BETTER_AUTH_SECRET:\?[^}]+\}/);
  assert.match(compose, /FLOQ_ENCRYPTION_KEY:\s*\$\{FLOQ_ENCRYPTION_KEY:\?[^}]+\}/);
  assert.match(compose, /FLOQ_BOOTSTRAP_ADMIN_EMAIL:\s*\$\{FLOQ_BOOTSTRAP_ADMIN_EMAIL:\?[^}]+\}/);
  assert.match(compose, /FLOQ_PORT:\s*"8787"/);
  assert.match(compose, /FLOQ_HOST:\s*"0\.0\.0\.0"/);
  assert.match(compose, /BETTER_AUTH_URL:\s*http:\/\/127\.0\.0\.1:8787/);
  assert.match(compose, /FLOQ_WHATSAPP_BUILTIN:\s*"0"/);
  assert.match(compose, /pgdata:\/var\/lib\/postgresql\/data/);
  assert.match(compose, /shards:\/var\/lib\/floq\/shards/);
  assert.match(compose, /embeddings:\/var\/lib\/floq\/embeddings/);
  assert.match(compose, /^volumes:\s*$/m);
  assert.doesNotMatch(compose, /\n\s{2}(?:waha|redis|dragonfly):\s*\n/);
});

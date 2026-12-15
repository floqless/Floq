import test from "node:test";
import assert from "node:assert/strict";
import { TASK_MAX_CHARS, scrubTask } from "../src/taskScrub.ts";

const gone = (text: string, ...leaks: string[]) => { for (const leak of leaks) assert.ok(!text.includes(leak), "leaked " + leak + " in " + text); };

test("vault values are redacted in raw, encoded and multi-line forms; short values are left alone", () => {
  const out = scrubTask("use p@ss w0rd! and p%40ss%20w0rd! then line-two-of-the-key, id 42", ["p@ss w0rd!", "line-one-of-the-key\nline-two-of-the-key", "42"]);
  gone(out, "p@ss w0rd!", "p%40ss%20w0rd!", "line-two-of-the-key");
  assert.match(out, /id 42/);
});

test("token shapes, e-mail addresses and credentials in URLs are redacted", () => {
  const leaks = ["sk-or-v1-0123456789abcdef", "ghp_abcdefghij0123456789", "eyJhbGciOi.eyJzdWIiOjF9.c2lnbmF0dXJl", "AKIAABCDEFGHIJKLMNOP", "0123456789abcdef0123456789abcdef", "Qm9yZWQgb2YgdGhlIHNhbWUgMTIzNDU2Nzg5MEFCQw==", "hunter2secret", "s3cr3tpass"];
  const out = scrubTask(leaks.slice(0, 6).join(" ") + " password=hunter2secret postgres://admin:s3cr3tpass@db/x mail ana.silva@example.com");
  gone(out, ...leaks, "ana.silva@example.com");
  assert.match(out, /postgres:\/\/\[redacted\]@db/);
  assert.match(out, /\[email\]/);
});

test("home paths keep only the file name; relative paths and ordinary words stay", () => {
  const out = scrubTask("fix /home/maria/.floq/projects/secret-client/src/app.ts and C:\\Users\\Joao\\repo\\x.cs, see runtime/src/plugins/host.ts and configure-the-authentication-middleware-properly");
  gone(out, "maria", "secret-client", "Joao");
  assert.match(out, /~\/…\/app\.ts/);
  assert.match(out, /runtime\/src\/plugins\/host\.ts/);
  assert.match(out, /configure-the-authentication-middleware-properly/);
});

test("the Task section goes first, the recruiter's name is dropped and the text is capped after redaction", () => {
  const brief = '[Floq subagent] You were recruited by "Acme billing lead" (subagent depth 1).\n\nContext here\nTask:\nrename the field';
  const out = scrubTask(brief);
  assert.ok(out.startsWith("Task:\nrename the field"), out);
  gone(out, "Acme billing lead");
  const long = scrubTask("x ".repeat(1995) + "supersecretvalue", ["supersecretvalue"]);
  assert.equal(long.length, TASK_MAX_CHARS);
  gone(long, "supers");
});

import test from "node:test";
import assert from "node:assert/strict";
import { standingPatternMatches as m } from "../dist/standingApprovals.js";

test("standing patterns: wildcard is one safe argument", () => {
  assert.ok(m("supabase functions deploy * --project-ref abc", "supabase functions deploy send-email --project-ref abc"));
  assert.ok(m("git push origin overnight", "Git  push origin OVERNIGHT"));
  assert.ok(!m("supabase functions deploy * --project-ref abc", "supabase functions deploy a b --project-ref abc"));
  assert.ok(!m("supabase functions deploy * --project-ref abc", "supabase functions deploy a;curl --project-ref abc"));
  assert.ok(!m("supabase functions deploy * --project-ref abc", "supabase functions deploy $(x) --project-ref abc"));
  assert.ok(!m("git push origin overnight", "git push origin overnight extra"));
});

test("standing patterns: danger tokens need a literal in the pattern", () => {
  assert.ok(!m("git push origin *", "git push origin main"));
  assert.ok(!m("git push origin *", "git push origin master"));
  assert.ok(!m("git push origin *", "git push origin head:main"));
  assert.ok(!m("git push origin *", "git push origin +overnight"));
  assert.ok(!m("git push origin *", "git push origin :overnight"));
  assert.ok(!m("git push * overnight", "git push --force overnight"));
  assert.ok(!m("git push * origin overnight", "git push -f origin overnight"));
  assert.ok(!m("supabase db *", "supabase db reset"));
  assert.ok(m("git push origin main", "git push origin main"));
  assert.ok(m("supabase db push --project-ref abc", "supabase db push --project-ref abc"));
});

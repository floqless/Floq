import test from "node:test";
import assert from "node:assert/strict";
import { wakeHeard, wakePlan } from "../src/lib/voice/vocabulary.ts";
import { answerTo } from "../src/lib/voice/engine-utils.ts";
import { keepEarlier, type TranscriptEntry } from "../src/components/inbox/transcript-model.ts";

const PT = new Set(["olá", "ei", "floco", "loque", "flop", "bloco", "floor", "pouco", "coloque", "que", "horas"]);

test("a name the speech model does not know is heard as the words that sound like it", () => {
  const plan = wakePlan(["olá floq"], "pt", PT);
  assert.deepEqual(plan.unheard, []);
  for (const said of ["olá floco", "olá loque que horas", "[unk] olá floco"]) assert.equal(wakeHeard(said, plan).hit, true, said);
  for (const said of ["olá bloco", "olá coloque", "olá", "que horas"]) assert.equal(wakeHeard(said, plan).hit, false, said);
});

test("the spoken answer is the last text after this request, not an older equal one", () => {
  const at = (s: number) => new Date(1_800_000_000_000 + s * 1000).toISOString();
  const entries = [
    { id: "1", at: at(0), type: "user", text: "Que horas são?  [voice request]" }, { id: "2", at: at(1), type: "text", text: "Dez." },
    { id: "3", at: at(100), type: "user", text: "Que horas são?  [voice request]" },
  ];
  const since = Date.parse(at(90));
  assert.equal(answerTo(entries, "Que horas são?", since), null);
  assert.deepEqual(answerTo([...entries, { id: "4", at: at(101), type: "text", text: "Vou ver." }, { id: "5", at: at(102), type: "text", text: "Onze." }], "que horas são", since), { id: "5", text: "Onze." });
});

test("what was read of a chat stays when the runtime sends only its end", () => {
  const e = (id: string) => ({ id, at: null, type: "text", text: id }) as unknown as TranscriptEntry;
  const ids = (list: TranscriptEntry[]) => list.map((x) => x.id).join("");
  assert.equal(ids(keepEarlier(["a", "b", "c"].map(e), ["b", "c", "d"].map(e))), "abcd");
  assert.equal(ids(keepEarlier(["a", "b", "c", "d"].map(e), ["a", "d", "e"].map(e))), "abcde", "the first entry is where the turn began");
  assert.equal(ids(keepEarlier(["a", "b"].map(e), ["x", "y"].map(e))), "xy", "another chat");
  assert.equal(ids(keepEarlier(["a"].map(e), [])), "a");
});

import test from "node:test";
import assert from "node:assert/strict";
import { MEMORY_MAX_TEXT } from "../dist/memories.js";

test("a memory holds as much text as a canvas note (cards are memories)", () => {
  // The canvas note textarea allows 20,000 characters; a smaller memory cap made long cards fail to become (or update) memories.
  assert.ok(MEMORY_MAX_TEXT >= 20_000);
});

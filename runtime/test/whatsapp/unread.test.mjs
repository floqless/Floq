// A chat the user wrote in is read: from Floq, from the phone or WhatsApp Web, and even when the webhooks come out of order.
import test, { before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { bundle, cleanup, closeAll, harness } from "./helpers.mjs";

let plugin, migrations;
before(async () => {
  plugin = (await bundle("../../src/plugins/whatsapp/index.ts")).default;
  ({ migrations } = await bundle("../../src/plugins/whatsapp/migrations.ts"));
});
after(cleanup);
afterEach(closeAll);

const A = "5511900000001@c.us";
const now = () => Math.floor(Date.now() / 1000);
const incoming = (h, extra = {}) => h.message({ from: A, fromMe: false, body: "Are we still on for 3?", notifyName: "Marina", ...extra });
/** Sent from the phone or WhatsApp Web: it reaches Floq only through the webhook. */
const fromPhone = (h, extra = {}) => h.message({ from: "553488880000@c.us", to: A, fromMe: true, body: "Yes", ...extra });
const chat = async (h) => (await h.chats()).find((c) => c.chatId === A);
const pending = async (h) => (await h.get("/messages", { chatId: A })).receiptPending;

test("sending from Floq clears the unread count", async () => {
  const h = await harness(plugin, migrations, {});
  await incoming(h); await incoming(h); await h.idle();
  assert.equal((await chat(h)).unread, 2);
  await h.post("/send", { chatId: A, text: "yes" });
  await h.idle();
  assert.equal((await chat(h)).unread, 0);
});

test("a message sent from another device clears unread, the manual flag and the pending receipt, with no sendSeen from Floq", async () => {
  const h = await harness(plugin, migrations, { waha: async (_m, p) => (p.endsWith("/unread") ? { json: {} } : undefined) });
  await incoming(h); await incoming(h); await h.idle();
  await h.post("/chat/unread", { chatId: A });
  const from = h.requests.length;
  await fromPhone(h); await h.idle();
  const c = await chat(h);
  assert.equal(c.unread, 0);
  assert.equal(c.markedUnread, false);
  assert.equal(await pending(h), 0);
  assert.equal(h.requests.slice(from).filter((q) => q.path === "/api/sendSeen").length, 0);
});

test("a later incoming message makes the chat unread again, only for what came after the reply", async () => {
  const h = await harness(plugin, migrations, {});
  await incoming(h); await h.idle();
  await h.post("/send", { chatId: A, text: "yes" });
  await incoming(h, { body: "Great" }); await h.idle();
  assert.equal((await chat(h)).unread, 1);
  assert.equal(await pending(h), 1);
});

test("a reply whose webhook comes late does not read what was written after it", async () => {
  const h = await harness(plugin, migrations, {});
  await incoming(h, { timestamp: now() - 600 });
  await incoming(h, { timestamp: now() - 30 }); await h.idle();
  await fromPhone(h, { timestamp: now() - 300 }); await h.idle(); // late: it was written between the two
  assert.equal((await chat(h)).unread, 1);
  await fromPhone(h, { timestamp: now() }); await h.idle();
  assert.equal((await chat(h)).unread, 0);
});

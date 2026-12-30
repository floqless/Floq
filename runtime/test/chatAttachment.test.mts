import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile, truncate, link } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serveChatAttachment } from "../src/chatAttachment.js";
import { HttpError } from "../src/errors.js";

test("chat attachments serve only the requested upload and cap previews", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "chat-files-"));
  const id = randomUUID();
  const dir = join(home, ".floq", "attachments", id);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    try {
      await serveChatAttachment(home, url.pathname.slice(1), url.searchParams.get("name"), true, res);
    } catch (err) {
      res.writeHead(err instanceof HttpError ? err.status : 500).end();
    }
  });
  t.after(async () => {
    server.close();
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "a b.png"), "image bytes");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const read = (name: string, upload = id) => fetch(`http://127.0.0.1:${addr.port}/${upload}?name=${encodeURIComponent(name)}`);
  const response = await read("a b.png");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition")!, /^attachment/);
  assert.equal(await response.text(), "image bytes");
  for (const name of ["missing", "../other", "..\\other", ".", ".."]) assert.equal((await read(name)).status, 404);
  assert.equal((await read("a b.png", randomUUID())).status, 404);
  await writeFile(join(home, "outside"), "private");
  await link(join(home, "outside"), join(dir, "linked"));
  assert.equal((await read("linked")).status, 404);
  await truncate(join(dir, "a b.png"), 12 * 1024 * 1024 + 1);
  assert.equal((await read("a b.png")).status, 413);
});

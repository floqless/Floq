// The floq-data distribution (runtime/wsl/data): what the desktop imports next to the system image.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL("../wsl/" + path, import.meta.url), "utf8").replace(/\r/g, "");

test("floq-data shares its directory at the path floq-sys mounts", () => {
  const source = /^FLOQ_DATA_SOURCE=(.+)$/m.exec(read("etc/data.env"))?.[1];
  assert.equal(/^target=(.+)$/m.exec(read("data/floq-data-publish"))?.[1], source);
});

test("floq-data publishes at every start and reaches no Windows drive or program", () => {
  const config = read("data/wsl.conf");
  assert.match(config, /^\[boot\]\nsystemd=false\ncommand=\/usr\/local\/bin\/floq-data-publish$/m);
  assert.match(config, /^\[automount\]\nenabled=false$/m);
  assert.match(config, /^\[interop\]\nenabled=false$/m);
  assert.ok(read("data/build-rootfs.py").includes('"usr/local/bin/floq-data-publish": ("floq-data-publish", 0o755)'));
});

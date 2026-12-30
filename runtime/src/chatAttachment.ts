import type { ServerResponse } from "node:http";
import { realpath, lstat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { validAttachmentName } from "./attachments.js";
import { HttpError, notFound } from "./errors.js";
import { openHomeDir } from "./shard.js";
import { contentDisposition, openWithin } from "./workspaceFiles.js";

// The message supplies only an upload id and basename. Resolve both under the
// authenticated user's own home, even when a message came from another user.
export async function serveChatAttachment(home: string, id: string, name: string | null, preview: boolean, res: ServerResponse) {
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id) ||
      !validAttachmentName(name) || (process.platform === "win32" && /:|[. ]$/.test(name))) throw notFound();
  const root = join(await realpath(home), ".floq", "attachments", id);
  const dir = openHomeDir(home, join(home, ".floq", "attachments", id));
  if (!dir) throw notFound();
  try {
    const path = join(dir.path, name);
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile() || info.nlink !== 1) throw notFound();
    const file = await openWithin(root, path);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== info.ino || stat.dev !== info.dev || !stat.size) throw notFound();
      if (preview && stat.size > 12 * 1024 * 1024) throw new HttpError(413, "preview_too_large", "Image is too large to preview");
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": contentDisposition(name),
        "Content-Length": stat.size,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      await pipeline(file.createReadStream({ end: stat.size - 1 }), res).catch(() => {});
    } finally { await file.close(); }
  } finally { dir.close(); }
}

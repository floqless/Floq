import { useEffect, useMemo, useState } from "react";
import { IconBrandWhatsapp, IconLoader2, IconSearch } from "@tabler/icons-react";
import { toast } from "sonner";
import { chatTitle, matchesQuery, type Chat } from "@whatsapp-shared/chat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { RuntimeClient, RuntimeDataTarget } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";
import { kindOfFile } from "@/plugins/whatsapp/composer-utils";

/** WhatsApp is the built-in "waha" integration; its routes answer the owner only. */
const WA = "waha";

/** Whether WhatsApp is linked (an account is connected), asked once while the Artifacts tab is open. False for non-owners and when it is not set up. */
export function useWhatsappLinked(client: RuntimeClient, active: boolean): boolean {
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    client.pluginFetch<{ configured?: boolean; me?: unknown }>(WA, "/status")
      .then((status) => { if (alive) setLinked(Boolean(status.configured && status.me)); })
      .catch(() => { if (alive) setLinked(false); });
    return () => { alive = false; };
  }, [client, active]);
  return linked;
}

/** Share an artifact to a WhatsApp chat: pick the chat, the file goes out from the linked account as a document, image, video or audio. */
export function ArtifactShare({ client, target, entry }: { client: RuntimeClient; target: RuntimeDataTarget; entry: { name: string; path: string } }) {
  const [open, setOpen] = useState(false);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [caption, setCaption] = useState("");
  const [sendingTo, setSendingTo] = useState<string | null>(null);

  useEffect(() => {
    if (!open || chats) return;
    let alive = true;
    client.pluginFetch<{ chats?: Chat[] }>(WA, "/chats")
      .then((res) => { if (alive) { setChats(res.chats ?? []); setError(null); } })
      .catch((cause) => { if (alive) setError(errorMessage(cause)); });
    return () => { alive = false; };
  }, [open, chats, client]);

  const shown = useMemo(() => (chats ?? []).filter((chat) => matchesQuery(chat, query)).slice(0, 40), [chats, query]);

  async function send(chat: Chat) {
    if (sendingTo) return;
    setSendingTo(chat.chatId);
    const label = chatTitle(chat);
    const id = toast.loading(`Sending ${entry.name} to ${label}…`);
    try {
      const response = await fetch(await client.artifactDownloadUrl(target, entry.path));
      if (!response.ok) throw new Error(`Could not read ${entry.name} (${response.status})`);
      const blob = await response.blob();
      const file = new File([blob], entry.name, { type: blob.type || "application/octet-stream" });
      const { uploadId } = await client.pluginUpload(WA, file);
      await client.pluginFetch(WA, "/send-media", { method: "POST", body: { chatId: chat.chatId, kind: kindOfFile(file), uploadId, mime: file.type, filename: entry.name, ...(caption.trim() ? { caption: caption.trim() } : {}) } });
      toast.success(`Sent to ${label}`, { id, description: entry.name });
      setOpen(false); setCaption(""); setQuery("");
    } catch (cause) {
      toast.error(`${entry.name} was not sent`, { id, description: errorMessage(cause) });
    } finally { setSendingTo(null); }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 opacity-60 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100" aria-label={`Share ${entry.name} on WhatsApp`} title="Share on WhatsApp"><IconBrandWhatsapp /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 gap-2 p-2" aria-label={`Send ${entry.name} on WhatsApp`}>
        <p className="truncate px-1 text-xs font-medium" title={entry.name}>Send {entry.name} to…</p>
        <div className="relative">
          <IconSearch aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search chats" placeholder="Search chats" value={query} onChange={(event) => setQuery(event.target.value)} className="h-7 pl-7 text-xs" />
        </div>
        <Input aria-label="Caption (optional)" placeholder="Caption (optional)" value={caption} onChange={(event) => setCaption(event.target.value)} className="h-7 text-xs" />
        <div className="max-h-56 overflow-y-auto" role="list" aria-label="WhatsApp chats">
          {error ? <p role="alert" className="px-1 py-2 text-xs text-destructive">{error}</p>
            : !chats ? <p role="status" className="px-1 py-2 text-xs text-muted-foreground">Loading chats…</p>
            : shown.length === 0 ? <p className="px-1 py-2 text-xs text-muted-foreground">No chats found.</p>
            : shown.map((chat) => (
              <button key={chat.chatId} type="button" role="listitem" disabled={sendingTo !== null} onClick={() => void send(chat)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:opacity-60">
                <span className="min-w-0 flex-1 truncate">{chatTitle(chat)}</span>
                {sendingTo === chat.chatId && <IconLoader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />}
              </button>
            ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

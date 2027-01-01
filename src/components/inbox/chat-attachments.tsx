import { chatEvent } from "./chat-event";
import { ChatEventBadge } from "./chat-event-badge";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Attachment } from "@/components/canvas/canvas-send";
import { Spinner } from "@/components/ui/spinner";
import { IconDownload } from "@/components/icons";
import { FileIcon } from "@/components/agents/right-sidebar/file-icons";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { saveFile } from "@/lib/file-download";
import { useRuntime, errorMessage } from "@/lib/runtime/store";
import { splitChatAttachments, type ChatAttachment } from "@/lib/chat-attachments";

const images = new Map(Object.entries({
  jfif: "image/jpeg", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", bmp: "image/bmp",
}));

function AttachmentCard({ file }: { file: ChatAttachment }) {
  const { client } = useRuntime();
  const { id, name } = file;
  const mime = images.get(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
  const card = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!mime || !card.current) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: "320px" });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [mime]);
  const load = visible || open;
  useEffect(() => {
    if (!client || !mime || !load || failed) return;
    const controller = new AbortController();
    let objectUrl = "";
    void client.chatAttachment(id, name, true, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob.slice(0, blob.size, mime));
      setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl("");
    };
  }, [client, mime, id, name, load, failed]);
  const download = async () => {
    if (!client || saving) return;
    setSaving(true);
    try { await saveFile(await client.chatAttachment(id, name, false), name); }
    catch (error) { toast.error("Could not save attachment", { description: errorMessage(error) }); }
    finally { setSaving(false); }
  };
  return (
    <div ref={card} className="w-64 max-w-full overflow-hidden rounded-xl border border-border bg-card/80">
      {mime && !failed && (
        <button type="button" aria-label={`Preview ${name}`} disabled={!url} onClick={() => setOpen(true)}
          className="block aspect-video w-full cursor-zoom-in bg-muted/60 focus-visible:inset-ring-2 focus-visible:inset-ring-ring">
          {url ? <img src={url} alt={name} className="size-full object-contain" onError={() => setFailed(true)} />
            : <Spinner className="mx-auto size-4 text-muted-foreground" aria-label="Loading preview" />}
        </button>
      )}
      <button type="button" title={name} aria-label={`Save ${name}`} disabled={!client || saving} onClick={() => void download()}
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs hover:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-ring">
        <FileIcon name={name} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1"><span className="block truncate">{name}</span>
          {(failed || saving) && <span className="text-muted-foreground">{saving ? "Saving…" : "Preview unavailable"}</span>}
        </span>
        <IconDownload aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {open && <Dialog open onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[min(92vw,1100px)]">
          <DialogTitle className="truncate pr-8 text-sm">{name}</DialogTitle>
          <img src={url} alt={name} className="max-h-[76vh] w-full rounded-md object-contain" />
        </DialogContent>
      </Dialog>}
    </div>
  );
}

export function ChatMessageBody({ body, children }: { body: string; children: (text: string) => ReactNode }) {
  const event = chatEvent(body);
  if (event) return <ChatEventBadge event={event} raw={body} />;
  const { text, files } = splitChatAttachments(body);
  return <>
    {text && children(text)}
    {!!files.length && <div className={`flex min-w-0 flex-col items-end gap-2 ${text ? "mt-2" : ""}`}>
      {files.map((file, index) => <AttachmentCard key={file.id + file.name + index} file={file} />)}
    </div>}
  </>;
}

/** Keep the same footprint as AttachmentCard until the saved message replaces this one. */
export function SendingAttachments({ items }: { items: Attachment[] }) {
  return <div className="flex min-w-0 flex-col items-end gap-2 not-first:mt-2">
    {items.map(item => <div key={item.id} className="w-64 max-w-full overflow-hidden rounded-xl border border-border bg-card/80">
      {item.previewUrl ? <img src={item.previewUrl} alt={item.name} className="aspect-video w-full bg-muted/60 object-contain" />
        : images.has(item.name.split(".").pop()?.toLowerCase() ?? "") && <div className="aspect-video w-full bg-muted/60" />}
      <div className="flex items-center gap-2 px-3 py-2.5 text-xs">
        <FileIcon name={item.name} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        <Spinner aria-label="Sending attachment" className="size-4 shrink-0 text-muted-foreground" />
      </div>
    </div>)}
  </div>;
}

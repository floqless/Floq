// The "⋯" menu of a chat (row and header): archive, pin, mute, read state, info, clear, delete, block, exit group.
import { useCallback, useRef, useState, type CSSProperties } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger, toast } from "@/plugins/kit";
import { displayName, type Chat } from "@whatsapp-shared/chat";
import type { Features } from "@whatsapp-shared/features";
import { useWa, type Api } from "./context";
import { ConfirmDialog, isGroupChat } from "./group-dialogs";
import { IconArchive, IconBell, IconBellOff, IconBin, IconBlock, IconClearChat, IconDots, IconExit, IconInfo, IconMarkRead, IconMarkUnread, IconPinChat, IconPinOff, IconUnarchive } from "./icons-people";
import { fail } from "./people-utils";
import { ExportDialog } from "./export-dialog";
import { IconDownload } from "./icons-session";

type Ask = "clear" | "delete" | "leave";
interface Result { ok: boolean; localOnly?: boolean }
const HOUR = 3600_000;
/** "Always" is a date so far away that it never ends. */
const FOREVER = "2999-12-31T00:00:00.000Z";
const MUTES: Array<[string, () => string]> = [["8 hours", () => new Date(Date.now() + 8 * HOUR).toISOString()], ["1 week", () => new Date(Date.now() + 168 * HOUR).toISOString()], ["Always", () => FOREVER]];

export interface RowMenuTarget {
  chat: Chat;
  rect: { left: number; top: number; width: number; height: number };
  atPointer?: boolean;
  trigger?: HTMLButtonElement | null;
}

/** Says so when only the inbox changed: the engine could not do it on WhatsApp. */
const localNote = (r: Result, done: string, what: string) => (r.localOnly ? toast.success(done, { description: `Only in Floq: this WhatsApp engine cannot ${what}.` }) : toast.success(done));

async function runChatAction<T = Result>(api: Api, refreshChats: () => void, chatId: string, title: string, path: string, body: Record<string, unknown>, ok?: (r: T) => void): Promise<boolean> {
  try { const r = await api<T>(path, { method: "POST", body: { chatId, ...body } }); ok?.(r); refreshChats(); return true; }
  catch (e) { fail(title, e); return false; }
}

function confirmCopy(chat: Chat, features: Features): Record<Ask, { title: string; description: string; confirm: string }> {
  const name = displayName(chat);
  return {
    clear: { title: "Clear this chat?", description: `All messages are removed from this chat in Floq${features.clearChat ? " and on WhatsApp" : ". WhatsApp on your phone keeps them"}.`, confirm: "Clear chat" },
    delete: { title: "Delete this chat?", description: features.deleteChat ? "The chat is removed from WhatsApp and from Floq. It comes back if a new message arrives." : "The chat is removed from Floq only. It stays on your phone, and comes back here if a new message arrives.", confirm: "Delete chat" },
    leave: { title: "Exit this group?", description: `You will stop receiving messages from “${name}”.`, confirm: "Exit group" },
  };
}

function ChatMenuItems({
  chat,
  api,
  features,
  refreshChats,
  onInfo,
  onExport,
  onAsk,
}: {
  chat: Chat;
  api: Api;
  features: Features;
  refreshChats: () => void;
  onInfo?: () => void;
  onExport: () => void;
  onAsk: (kind: Ask) => void;
}) {
  const group = isGroupChat(chat);
  const unread = (chat.unread ?? 0) > 0 || chat.markedUnread === true;
  const run = <T = Result,>(title: string, path: string, body: Record<string, unknown>, ok?: (r: T) => void) =>
    runChatAction<T>(api, refreshChats, chat.chatId, title, path, body, ok);

  const archive = () => run("Could not change the archive", "/chat/archive", { archived: !chat.archived }, (r: Result) => localNote(r, chat.archived ? "Chat unarchived" : "Chat archived", "archive chats"));
  const pin = () => run("Could not change the pin", "/chat/pin", { pinned: !chat.pinned });
  const mute = (until: string | null) => run("Could not change the notifications", "/chat/mute", { until }, () => toast.success(until ? "Notifications muted" : "Notifications on"));
  const toggleRead = () => (unread ? run("Could not mark as read", "/read", {}) : run("Could not mark as unread", "/chat/unread", {}));
  const block = () => run("Could not change the block", "/contact/block", { blocked: !chat.blocked }, () => toast.success(chat.blocked ? "Contact unblocked" : "Contact blocked"));

  return (
    <>
      {onInfo && <DropdownMenuItem onSelect={onInfo}><IconInfo />{group ? "Group info" : "Contact info"}</DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => void archive()}>{chat.archived ? <IconUnarchive /> : <IconArchive />}{chat.archived ? "Unarchive chat" : "Archive chat"}</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void pin()}>{chat.pinned ? <IconPinOff /> : <IconPinChat />}{chat.pinned ? "Unpin chat" : "Pin chat"}</DropdownMenuItem>
      {chat.muted
        ? <DropdownMenuItem onSelect={() => void mute(null)}><IconBell />Unmute notifications</DropdownMenuItem>
        : (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><IconBellOff />Mute notifications</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="wa-portal wa-menu-sub wa-chat-menu-sub">
              {MUTES.map(([label, until]) => <DropdownMenuItem key={label} onSelect={() => void mute(until())}>{label}</DropdownMenuItem>)}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
      {(unread || features.markUnread) && <DropdownMenuItem onSelect={() => void toggleRead()}>{unread ? <IconMarkRead /> : <IconMarkUnread />}{unread ? "Mark as read" : "Mark as unread"}</DropdownMenuItem>}
      <DropdownMenuItem onSelect={onExport}><IconDownload />Export chat</DropdownMenuItem>
      <DropdownMenuSeparator />
      {!group && !chat.isSelf && features.block && <DropdownMenuItem onSelect={() => void block()}><IconBlock />{chat.blocked ? "Unblock" : "Block"}</DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => onAsk("clear")}><IconClearChat />Clear chat</DropdownMenuItem>
      {group && <DropdownMenuItem variant="destructive" onSelect={() => onAsk("leave")}><IconExit />Exit group</DropdownMenuItem>}
      <DropdownMenuItem variant="destructive" onSelect={() => onAsk("delete")}><IconBin />Delete chat</DropdownMenuItem>
    </>
  );
}

/** Shared single menu instance for the chat list rows, anchored to whichever row button or pointer opened it. */
export function ChatRowMenu({
  target,
  menuSeq,
  onClose,
  onInfo,
  onGone,
}: {
  target: RowMenuTarget | null;
  menuSeq: number;
  onClose: () => void;
  onInfo?: (chat: Chat) => void;
  onGone?: (chat: Chat) => void;
}) {
  const { api, features, refreshChats } = useWa();
  const [exporting, setExporting] = useState<{ chat: Chat; open: boolean } | null>(null);
  const [confirming, setConfirming] = useState<{ kind: Ask; chat: Chat; open: boolean } | null>(null);

  const isOpenRef = useRef(false);
  isOpenRef.current = Boolean(target);
  const lastTargetRef = useRef<RowMenuTarget | null>(null);
  if (target) lastTargetRef.current = target;
  const restoreFocusRef = useRef<HTMLButtonElement | null>(null);
  if (target) restoreFocusRef.current = target.atPointer ? null : (target.trigger ?? null);
  const interactedOutsideRef = useRef(false);
  const openingDialogRef = useRef(false);

  const handleOpenChange = useCallback((open: boolean) => {
    if (!open) onClose();
  }, [onClose]);

  const active = target ?? lastTargetRef.current;
  const anchorStyle: CSSProperties = active
    ? {
        position: "fixed",
        left: active.rect.left,
        top: active.rect.top,
        width: active.rect.width,
        height: active.rect.height,
        pointerEvents: "none",
      }
    : { position: "fixed", left: -9999, top: -9999, width: 0, height: 0, pointerEvents: "none" };

  const confirmAction = async (kind: Ask, chat: Chat) => {
    if (kind === "clear" && await runChatAction<Result>(api, refreshChats, chat.chatId, "Could not clear the chat", "/chat/clear", {}, (r) => localNote(r, "Chat cleared", "clear chats"))) return;
    if (kind === "delete" && await runChatAction<Result>(api, refreshChats, chat.chatId, "Could not delete the chat", "/chat/delete", {}, (r) => localNote(r, "Chat deleted", "delete chats"))) { onGone?.(chat); return; }
    if (kind === "leave" && await runChatAction(api, refreshChats, chat.chatId, "Could not exit the group", "/group/leave", {}, () => toast.success("You left the group"))) onGone?.(chat);
  };

  return (
    <>
      <DropdownMenu open={Boolean(target)} onOpenChange={handleOpenChange} modal={false}>
        <DropdownMenuTrigger asChild>
          <span aria-hidden="true" tabIndex={-1} style={anchorStyle} />
        </DropdownMenuTrigger>
        {active && (
          <DropdownMenuContent
            key={menuSeq}
            {...(active.atPointer ? { side: "bottom" as const, align: "start" as const, alignOffset: 0, sideOffset: 0 } : { align: "end" as const })}
            className="wa-portal wa-menu wa-chat-menu"
            onPointerDownOutside={() => { interactedOutsideRef.current = true; }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              const btn = restoreFocusRef.current;
              restoreFocusRef.current = null;
              const skip = isOpenRef.current || interactedOutsideRef.current || openingDialogRef.current;
              interactedOutsideRef.current = false;
              openingDialogRef.current = false;
              if (btn && !skip) btn.focus();
            }}
          >
            <ChatMenuItems
              chat={active.chat}
              api={api}
              features={features}
              refreshChats={refreshChats}
              onInfo={onInfo ? () => { openingDialogRef.current = true; onInfo(active.chat); } : undefined}
              onExport={() => { openingDialogRef.current = true; setExporting({ chat: active.chat, open: true }); }}
              onAsk={(kind) => { openingDialogRef.current = true; setConfirming({ kind, chat: active.chat, open: true }); }}
            />
          </DropdownMenuContent>
        )}
      </DropdownMenu>
      {exporting && (
        <ExportDialog
          open={exporting.open}
          onOpenChange={(o) => { if (!o) setExporting((s) => (s ? { ...s, open: false } : null)); }}
          chat={exporting.chat}
        />
      )}
      {confirming && (
        <ConfirmDialog
          open={confirming.open}
          onOpenChange={(o) => { if (!o) setConfirming((s) => (s ? { ...s, open: false } : null)); }}
          {...confirmCopy(confirming.chat, features)[confirming.kind]}
          onConfirm={() => confirmAction(confirming.kind, confirming.chat)}
        />
      )}
    </>
  );
}

/** onInfo: shows "Contact info" / "Group info" when given. onGone: the chat is no longer in the list (deleted, left): close it. */
export function ChatMenu({ chat, onInfo, onGone }: { chat: Chat; onInfo?: () => void; onGone?: () => void }) {
  const { api, features, refreshChats } = useWa();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [exporting, setExporting] = useState(false);
  const [open, setOpen] = useState(false);
  const name = displayName(chat);

  const confirm = async () => {
    const kind = ask;
    if (kind === "clear" && await runChatAction<Result>(api, refreshChats, chat.chatId, "Could not clear the chat", "/chat/clear", {}, (r) => localNote(r, "Chat cleared", "clear chats"))) return;
    if (kind === "delete" && await runChatAction<Result>(api, refreshChats, chat.chatId, "Could not delete the chat", "/chat/delete", {}, (r) => localNote(r, "Chat deleted", "delete chats"))) { onGone?.(); return; }
    if (kind === "leave" && await runChatAction(api, refreshChats, chat.chatId, "Could not exit the group", "/group/leave", {}, () => toast.success("You left the group"))) onGone?.();
  };

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="wa-iconbtn" aria-label={`Menu of ${name}`} title="Menu"><IconDots /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="wa-portal wa-menu wa-chat-menu">
          <ChatMenuItems
            chat={chat}
            api={api}
            features={features}
            refreshChats={refreshChats}
            onInfo={onInfo}
            onExport={() => setExporting(true)}
            onAsk={setAsk}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <ExportDialog open={exporting} onOpenChange={setExporting} chat={chat} />
      <ConfirmDialog open={ask !== null} onOpenChange={(o) => { if (!o) setAsk(null); }} {...confirmCopy(chat, features)[ask ?? "delete"]} onConfirm={confirm} />
    </>
  );
}

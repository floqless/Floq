import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Mention from "@tiptap/extension-mention";
import Placeholder from "@tiptap/extension-placeholder";
import type { JSONContent } from "@tiptap/core";
import { IconArrowUp } from "@tabler/icons-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ProviderIcon } from "@/components/agents/provider";
import { STATE_DOT } from "@/components/agents/session-terminal";
import { resolveChannelRoute } from "@/lib/channels";
import type { SessionSummary } from "@/lib/runtime/types";

type Node = JSONContent;

function inlineToText(node: Node): string {
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return `@${node.attrs?.label ?? node.attrs?.id ?? ""}`;
  let text = node.text ?? "";
  for (const mark of node.marks ?? []) {
    if (mark.type === "bold") text = `**${text}**`;
    else if (mark.type === "italic") text = `_${text}_`;
    else if (mark.type === "strike") text = `~~${text}~~`;
    else if (mark.type === "code") text = `\`${text}\``;
    else if (mark.type === "link") text = `[${text}](${mark.attrs?.href ?? ""})`;
  }
  return text;
}

function blockToText(node: Node, depth = 0): string {
  const kids = node.content ?? [];
  switch (node.type) {
    case "paragraph":
      return kids.map(inlineToText).join("");
    case "heading":
      return `${"#".repeat(node.attrs?.level ?? 1)} ${kids.map(inlineToText).join("")}`;
    case "codeBlock":
      return `\`\`\`${node.attrs?.language ?? ""}\n${kids.map((kid) => kid.text ?? "").join("")}\n\`\`\``;
    case "blockquote":
      return kids
        .map((kid) => blockToText(kid, depth))
        .join("\n")
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "bulletList":
      return kids
        .map((item) => `${"  ".repeat(depth)}- ${(item.content ?? []).map((child) => blockToText(child, depth + 1)).join("\n")}`)
        .join("\n");
    case "orderedList":
      return kids
        .map((item, index) => `${"  ".repeat(depth)}${index + 1}. ${(item.content ?? []).map((child) => blockToText(child, depth + 1)).join("\n")}`)
        .join("\n");
    default:
      return kids.map((kid) => blockToText(kid, depth)).join("\n");
  }
}

export function channelDocToText(doc: Node): string {
  return (doc.content ?? []).map((node) => blockToText(node)).join("\n\n").trim();
}

const draftKey = (channelId: string) => `floq.channelComposer.draft.${channelId}`;
const readDraft = (channelId: string): JSONContent | string => {
  try {
    const raw = localStorage.getItem(draftKey(channelId));
    return raw ? (JSON.parse(raw) as JSONContent) : "";
  } catch {
    return "";
  }
};
const writeDraft = (channelId: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(draftKey(channelId));
    else localStorage.setItem(draftKey(channelId), value);
  } catch {
    /* storage unavailable */
  }
};

interface MentionItem {
  id: string;
  label: string;
}

interface MentionState {
  items: MentionItem[];
  index: number;
  command: (item: MentionItem) => void;
  rect: DOMRect | null;
}

interface ChannelComposerProps {
  channelId: string;
  channelName: string;
  owner: SessionSummary | undefined;
  members: SessionSummary[];
  /** Overrides who an unmentioned message goes to (a thread's assignee). Falls back to the owner. */
  defaultTarget?: SessionSummary;
  /** Separates drafts: one per channel, or one per thread. Defaults to the channel id. */
  draftScope?: string;
  placeholder?: string;
  label?: string;
  /** Text under the box when nothing would receive the message. */
  noTargetHint?: string;
  archived: boolean;
  sending: boolean;
  onSend: (body: string) => Promise<boolean>;
  onUnarchive: () => void;
}

export default function ChannelComposer({
  channelId,
  channelName,
  owner,
  members,
  defaultTarget,
  draftScope,
  placeholder,
  label,
  noTargetHint,
  archived,
  sending,
  onSend,
  onUnarchive,
}: ChannelComposerProps) {
  const scope = draftScope ?? channelId;
  const [mention, setMention] = useState<MentionState | null>(null);
  const mentionRef = useRef<MentionState | null>(null);
  mentionRef.current = mention;

  const latest = useRef({ channelId: scope, members, sending, onSend });
  latest.current = { channelId: scope, members, sending, onSend };
  const sendRef = useRef<() => void>(() => undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, horizontalRule: false, link: { openOnClick: false, autolink: true } }),
      Placeholder.configure({
        placeholder: placeholder ?? `Message #${channelName}…  @ to mention a member`,
      }),
      Mention.configure({
        HTMLAttributes: { class: "rounded bg-muted px-1 font-medium text-foreground" },
        suggestion: {
          char: "@",
          items: ({ query }) => {
            const q = query.trim().toLowerCase();
            return latest.current.members
              .filter((member) => !q || member.title.toLowerCase().includes(q))
              .slice(0, 8)
              .map((member) => ({ id: member.id, label: member.title }));
          },
          render: () => ({
            onStart: (props) =>
              setMention({
                items: props.items as MentionItem[],
                index: 0,
                command: props.command,
                rect: props.clientRect?.() ?? null,
              }),
            onUpdate: (props) =>
              setMention((current) => ({
                items: props.items as MentionItem[],
                index: Math.min(current?.index ?? 0, Math.max(0, props.items.length - 1)),
                command: props.command,
                rect: props.clientRect?.() ?? null,
              })),
            onKeyDown: ({ event }) => {
              const state = mentionRef.current;
              if (!state || state.items.length === 0) return false;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                const step = event.key === "ArrowDown" ? 1 : -1;
                setMention({ ...state, index: (state.index + step + state.items.length) % state.items.length });
                return true;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                state.command(state.items[state.index]);
                return true;
              }
              if (event.key === "Escape") {
                setMention(null);
                return true;
              }
              return false;
            },
            onExit: () => setMention(null),
          }),
        },
      }),
    ],
    editable: !archived,
    content: readDraft(scope),
    editorProps: {
      attributes: {
        "aria-label": label ?? `Message #${channelName}`,
        class:
          "min-h-[2.25rem] max-h-[32vh] overflow-y-auto px-1 py-1 text-sm leading-relaxed outline-none [&_a]:text-primary-text [&_a]:underline [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[12px] [&_p]:my-0 [&_pre]:my-1 [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-[12px] [&_p.is-editor-empty:first-child]:before:pointer-events-none [&_p.is-editor-empty:first-child]:before:float-left [&_p.is-editor-empty:first-child]:before:h-0 [&_p.is-editor-empty:first-child]:before:text-muted-foreground/70 [&_p.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]",
      },
      handleKeyDown: (view, event) => {
        if (mentionRef.current && mentionRef.current.items.length > 0) return false;
        if (event.key === "Escape") {
          (view.dom as HTMLElement).blur();
          return true;
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          sendRef.current();
          return true;
        }
        const $from = view.state.selection.$from;
        const inList = $from.depth >= 2 && $from.node($from.depth - 1).type.name === "listItem";
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !inList && $from.parent.type.name !== "codeBlock") {
          event.preventDefault();
          sendRef.current();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: instance }) => {
      clearTimeout(saveTimer.current);
      const id = latest.current.channelId;
      saveTimer.current = setTimeout(
        () => writeDraft(id, instance.isEmpty ? null : JSON.stringify(instance.getJSON())),
        300,
      );
    },
  });

  useEffect(() => () => clearTimeout(saveTimer.current), []);

  useEffect(() => {
    editor?.setEditable(!archived);
  }, [editor, archived]);

  const state = useEditorState({
    editor,
    selector: ({ editor: instance }) => ({
      empty: !instance || instance.isEmpty,
      text: instance ? channelDocToText(instance.getJSON()) : "",
    }),
  });

  const fallback = defaultTarget ?? owner;
  const route = useMemo(
    () => resolveChannelRoute(state?.text ?? "", fallback?.id ?? null, members),
    [state?.text, fallback?.id, members],
  );

  const memberMap = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const targetNames = route.targetIds.map((id) => memberMap.get(id)?.title).filter((t): t is string => !!t);

  async function submit() {
    if (!editor || latest.current.sending || archived) return;
    const body = channelDocToText(editor.getJSON());
    if (!body) return;
    const ok = await latest.current.onSend(body);
    if (ok) {
      editor.commands.clearContent(true);
      writeDraft(latest.current.channelId, null);
    }
  }
  sendRef.current = () => void submit();

  if (archived) {
    return (
      <div className="shrink-0 border-t border-border bg-card/60 px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 px-4 py-2.5 text-sm">
          <span className="text-muted-foreground">This channel is archived. Restore it to continue messaging.</span>
          <Button type="button" variant="outline" size="sm" onClick={onUnarchive}>
            Restore
          </Button>
        </div>
      </div>
    );
  }

  const canSend = !sending && !state?.empty && Boolean(state?.text);

  return (
    <div className="shrink-0 border-t border-border bg-card/50 px-4 py-3 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-card px-3 py-2 transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
          <EditorContent editor={editor} />
          <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-xs text-muted-foreground">
            <span className="min-w-0 truncate">
              {route.mode === "mentions" && targetNames.length > 0
                ? `To: ${targetNames.join(", ")}`
                : fallback
                  ? `To: ${fallback.title} (${defaultTarget ? "assignee" : "owner"})`
                  : (noTargetHint ?? "No owner: @mention an agent to deliver this")}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <span className="hidden text-[11px] sm:inline">Enter to send · Shift+Enter for new line</span>
              <Button
                type="button"
                size="icon-sm"
                className="size-7 rounded-lg"
                disabled={!canSend}
                aria-label="Send message"
                aria-busy={sending}
                onClick={() => void submit()}
              >
                {sending ? <Spinner /> : <IconArrowUp size={15} />}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {mention && mention.items.length > 0 && mention.rect && (
        <div
          role="listbox"
          aria-label="Mention a channel member"
          className="fixed z-50 w-64 overflow-hidden rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
          style={{
            left: Math.max(8, Math.min(mention.rect.left, window.innerWidth - 264)),
            bottom: window.innerHeight - mention.rect.top + 6,
          }}
        >
          {mention.items.map((item, index) => {
            const member = memberMap.get(item.id);
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === mention.index}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors",
                  index === mention.index ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => mention.command(item)}
              >
                {member && <AgentAvatar session={member} size={18} />}
                <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                {member && <ProviderIcon provider={member.provider} className="size-3.5 text-muted-foreground" />}
                {member && <span className={cn("size-1.5 shrink-0 rounded-full", STATE_DOT[member.state])} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

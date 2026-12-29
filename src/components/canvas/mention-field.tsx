import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from "@tiptap/react";
import type { JSONContent } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import Mention from "@tiptap/extension-mention";
import Placeholder from "@tiptap/extension-placeholder";
import StarterKit from "@tiptap/starter-kit";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { IconUsersGroup } from "@/components/icons";
import { EVERYONE, mentionAt, mentionChoices, splitMentions } from "@/lib/project-group";
import type { GroupMember } from "@/lib/runtime/types";
import { MentionChip } from "./mention-chip";

const Chip = ({ node }: NodeViewProps) => <NodeViewWrapper as="span" className="mention-node"><MentionChip name={String(node.attrs.label)} /></NodeViewWrapper>;
const GroupMention = Mention.extend({ addNodeView: () => ReactNodeViewRenderer(Chip, { as: "span" }), addProseMirrorPlugins: () => [] }).configure({ renderText: ({ node }) => `@${node.attrs.label}` });

const toDoc = (text: string, members: readonly GroupMember[]): JSONContent => ({
  type: "doc",
  content: text.split("\n").map((line) => ({ type: "paragraph", content: splitMentions(line, members).map((part) => (part.name ? { type: "mention", attrs: { id: part.name, label: part.name } } : { type: "text", text: part.text })) })),
});
const toText = (doc: JSONContent): string => (doc.content ?? []).map((line) => (line.content ?? []).map((n) => (n.type === "mention" ? `@${n.attrs?.label}` : n.type === "hardBreak" ? "\n" : n.text ?? "")).join("")).join("\n");

export interface MentionFieldHandle { focus: () => void; set: (text: string) => void }

/** The field of the group: plain text, in which a named member is a chip with a face. */
export function MentionField({ ref, members, initial, label, placeholder, onChange, onSend }: { ref: Ref<MentionFieldHandle>; members: readonly GroupMember[]; initial: string; label: string; placeholder: string; onChange: (text: string) => void; onSend: () => void }) {
  const list = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [picked, setPicked] = useState(0);
  const names = query === null ? [] : mentionChoices(members, query);
  const at = Math.min(picked, names.length - 1);
  const closed = useRef(false);

  /** The name being written before the caret. */
  const writing = (view: EditorView) => {
    const { $from, empty } = view.state.selection;
    if (!empty) return null;
    const found = mentionAt($from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc"), $from.parentOffset);
    return found && { ...found, from: $from.start() + found.from, to: $from.pos };
  };
  const look = (view: EditorView) => { const next = closed.current ? null : writing(view)?.query ?? null; setQuery(next); };
  const insert = (view: EditorView, name: string) => {
    const found = writing(view);
    if (!found) return;
    const { schema, tr } = view.state;
    view.dispatch(tr.replaceWith(found.from, found.to, [schema.nodes.mention!.create({ id: name, label: name }), schema.text(" ")]).scrollIntoView());
    setQuery(null);
    view.focus();
  };
  const latest = useRef({ names, at, members, onChange, onSend, look, insert, writing });
  latest.current = { names, at, members, onChange, onSend, look, insert, writing };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, horizontalRule: false, blockquote: false, bold: false, italic: false, strike: false, underline: false, code: false, codeBlock: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, link: false, trailingNode: false }),
      Placeholder.configure({ placeholder }),
      GroupMention,
    ],
    content: toDoc(initial, members),
    autofocus: window.matchMedia("(pointer: coarse)").matches ? false : "end",
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": "true", "aria-label": label, "aria-autocomplete": "list", class: "mention-field" },
      clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, "\n", (n) => (n.type.name === "mention" ? `@${n.attrs.label}` : "\n")),
      // Text only: what is pasted has no style, and names in it become chips.
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
        if (!text) return false;
        const doc = view.state.schema.nodeFromJSON(toDoc(text, latest.current.members));
        view.dispatch(view.state.tr.replaceSelection(doc.slice(1, doc.content.size - 1)).scrollIntoView());
        return true;
      },
      // A name written in full needs no picking.
      handleTextInput: (view, _from, _to, text) => {
        const found = text === " " ? latest.current.writing(view) : null;
        const whole = found?.query.toLowerCase();
        const all = [...latest.current.members.map((m) => m.name), EVERYONE];
        const name = whole ? all.find((n) => n.toLowerCase() === whole) : undefined;
        if (!name || all.some((n) => n.toLowerCase().startsWith(`${whole} `))) return false;
        latest.current.insert(view, name);
        return true;
      },
      handleKeyDown: (view, e) => {
        if (e.isComposing) return false;
        const now = latest.current;
        if (now.names.length) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { setPicked((now.at + (e.key === "ArrowDown" ? 1 : now.names.length - 1)) % now.names.length); return true; }
          if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); now.insert(view, now.names[now.at]!); return true; }
          if (e.key === "Escape") { e.stopPropagation(); closed.current = true; setQuery(null); return true; }
        }
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); now.onSend(); return true; }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => { closed.current = false; setPicked(0); latest.current.look(e.view); latest.current.onChange(toText(e.getJSON())); },
    onSelectionUpdate: ({ editor: e }) => latest.current.look(e.view),
    onBlur: () => setQuery(null),
  });
  useImperativeHandle(ref, () => ({ focus: () => editor?.commands.focus("end"), set: (text) => { editor?.commands.setContent(toDoc(text, latest.current.members), { emitUpdate: true }); } }), [editor]);
  useEffect(() => {
    const el = editor?.view.dom;
    if (!el) return;
    if (names.length) { el.setAttribute("aria-controls", list); el.setAttribute("aria-activedescendant", `${list}-${at}`); }
    else { el.removeAttribute("aria-controls"); el.removeAttribute("aria-activedescendant"); }
  }, [editor, list, names.length, at]);

  return (
    <>
      {names.length > 0 && (
        <ul id={list} role="listbox" aria-label="People in this group" className="group-names">
          {names.map((name, i) => {
            const member = members.find((m) => m.name === name);
            return (
              <li key={name} id={`${list}-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setPicked(i)} onMouseDown={(e) => { e.preventDefault(); if (editor) insert(editor.view, name); }}>
                {member ? <AgentAvatar session={member} size={24} badge={false} /> : <IconUsersGroup className="size-6 p-0.5 text-muted-foreground" aria-hidden="true" />}
                <span className="truncate">{name === EVERYONE && !member ? "everyone" : name}</span>
              </li>
            );
          })}
        </ul>
      )}
      <EditorContent editor={editor} className="min-w-0 flex-1" />
    </>
  );
}

import { ChatArtifactProject, useArtifactImages } from "@/components/inbox/chat-artifact-images";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import { openLink } from "@/components/inbox/parts";
import { IconUsersGroup } from "@/components/icons";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { recruitedBy } from "@/lib/bots";
import { useBots } from "@/lib/bots-store";
import { markdownToHtml } from "@/lib/markdown-lite";
import { EVERYONE, markMentions, mentionSlots } from "@/lib/project-group";
import { useRuntime } from "@/lib/runtime/store";
import type { GroupMember } from "@/lib/runtime/types";

/** What a chip needs to know about the group it is in. */
export const GroupContext = createContext<{ members: readonly GroupMember[]; doing: (member: GroupMember) => string }>({ members: [], doing: () => "" });

/** A named member: face and name, and who that is on hover. `open` is missing where a click has nothing to open. */
export function MentionChip({ name, open }: { name: string; open?: (sessionId: string) => void }) {
  const { members, doing } = useContext(GroupContext);
  const { sessions, info } = useRuntime();
  const { bots } = useBots();
  const member = members.find((m) => m.name.toLowerCase() === name.toLowerCase());
  const face = member ? <AgentAvatar session={member} size={16} badge={false} /> : <IconUsersGroup aria-hidden="true" />;
  const session = sessions.find((s) => s.id === member?.sessionId);
  const bot = bots.find((b) => b.id === member?.botId);
  const provider = session?.provider ?? member?.provider ?? "claude";
  const model = session ? session.model : bot?.model;
  const label = model && (info?.providers.find((p) => p.id === provider)?.models?.find((m) => m.id === model)?.label ?? model);
  const canOpen = open && member?.sessionId;
  return (
    <HoverCard openDelay={250} closeDelay={80}>
      <HoverCardTrigger asChild>
        {canOpen
          ? <button type="button" className="mention-chip" onClick={() => open(member.sessionId!)}>{face}{member.name}</button>
          : <span className="mention-chip">{face}{member?.name ?? name}</span>}
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" className="w-64 p-3">
        {member ? (
          <div className="flex items-start gap-3">
            <AgentAvatar session={member} size={36} badge={false} />
            <div className="min-w-0 flex-1 text-xs text-muted-foreground">
              <p className="truncate text-sm font-semibold text-foreground">{member.name}</p>
              {bot?.recruitedBy && <p className="mt-0.5">{recruitedBy(bot, bots)}</p>}
              {bot?.job && <p className="mt-0.5 line-clamp-2">{bot.job}</p>}
              <p className="mt-2 flex items-center gap-1.5"><ProviderIcon provider={provider} className="size-3.5" /><span className="truncate">{PROVIDER_LABEL[provider]}{label ? ` · ${label}` : ""}</span></p>
              <p className="mt-1">{doing(member)}</p>
            </div>
          </div>
        ) : <p className="text-xs text-muted-foreground">Everyone in this group gets the message.</p>}
      </HoverCardContent>
    </HoverCard>
  );
}

/** Text of the group, with a chip where someone is named. */
export function GroupText({ text, onOpen }: { text: string; onOpen: (sessionId: string) => void }) {
  const { members } = useContext(GroupContext);
  const projectId = useContext(ChatArtifactProject);
  const names = members.map((m) => m.name).join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the names decide, not the list, which is new at every refresh
  const html = useMemo(() => mentionSlots(markdownToHtml(markMentions(text, members), { breaks: true, copyCode: true, projectId }), members), [text, names, projectId]);
  const box = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState<{ html: string; places: HTMLElement[] }>({ html: "", places: [] });
  useLayoutEffect(() => { setSlots({ html, places: [...(box.current?.querySelectorAll<HTMLElement>("[data-mention]") ?? [])] }); }, [html]);
  const images = useArtifactImages(box, html, projectId);
  const content = useMemo(() => ({ __html: html }), [html]);
  const chips: ReactNode[] = slots.html === html ? slots.places.map((el, i) => createPortal(<MentionChip name={el.dataset.mention ?? EVERYONE} open={onOpen} />, el, String(i))) : [];
  return <><div ref={box} className="chat-text" onClick={(e: MouseEvent<HTMLDivElement>) => openLink(e)} dangerouslySetInnerHTML={content} />{chips}{images}</>;
}

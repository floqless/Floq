import { IconAlertTriangle, IconChevronDown, IconCircleCheck, IconInfoCircle, IconX } from "@/components/icons";
import type { ChatEvent } from "./chat-event";

const styles = {
  success: [IconCircleCheck, "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"],
  warning: [IconAlertTriangle, "bg-amber-500/10 text-amber-800 dark:text-amber-300"],
  negative: [IconX, "bg-red-500/10 text-red-800 dark:text-red-300"],
  info: [IconInfoCircle, "bg-sky-500/10 text-sky-800 dark:text-sky-300"],
} as const;

export function ChatEventBadge({ event, raw }: { event: ChatEvent; raw: string }) {
  const [Icon, color] = styles[event.tone];
  return <div className="flex min-w-0 flex-col gap-1.5 py-1 text-left text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className={"inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium " + color}>
        <Icon aria-hidden className="size-3.5" />{event.label}
      </span>
      {event.agent && <span className="text-xs font-medium">{event.agent}</span>}
      {event.approval && <span className="text-xs text-muted-foreground">Transcript · Unverified</span>}
    </div>
    <div className="whitespace-pre-wrap leading-5">{event.body}</div>
    <details className="group/event text-xs text-muted-foreground">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">
        {event.meta && <span>{event.meta}</span>}
        <span className="inline-flex items-center gap-1 hover:text-foreground">Details<IconChevronDown aria-hidden className="size-3 group-open/event:rotate-180" /></span>
      </summary>
      <div className="mt-1 select-text whitespace-pre-wrap border-t pt-2 font-mono text-xs leading-5">{raw}</div>
    </details>
  </div>;
}

import { useId, useState, type ReactNode } from "react";
import { IconAlertTriangle, IconBell, IconBrain, IconChevronRight, IconCircle, IconCircleCheck, IconCircleX, IconExternalLink, IconFileText, IconFolder, IconInfoCircle, IconListCheck, IconMessageQuestion, IconPencil, IconPlug, IconRobot, IconSearch, IconTerminal2, IconTool, IconWorld } from "@/components/icons";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { CARD, LinkedText, MessageText, WebLink } from "./parts";
import { fileName, liveLabel, stepsLabel, toolLabel, type FileChange, type PlanItem, type Step, type ToolCall, type ToolKind } from "./transcript-model";

const ICONS: Record<ToolKind, typeof IconTool> = { command: IconTerminal2, read: IconFileText, edit: IconPencil, search: IconSearch, list: IconFolder, web: IconWorld, plan: IconListCheck, question: IconMessageQuestion, agent: IconRobot, mcp: IconPlug, other: IconTool };
const ENDED: Partial<Record<ToolCall["status"], string>> = { failed: "Failed", declined: "Declined", stopped: "Stopped" };

function Counts({ added, removed }: { added: number; removed: number }) {
  if (!added && !removed) return null;
  return <span className="shrink-0 text-xs tabular-nums"><span className="sr-only">{added} lines added, {removed} removed</span><span aria-hidden="true">{added > 0 && <span className="text-emerald-700 dark:text-emerald-400">+{added}</span>}{added > 0 && removed > 0 && " "}{removed > 0 && <span className="text-red-700 dark:text-red-400">−{removed}</span>}</span></span>;
}

function DiffLines({ file }: { file: FileChange }) {
  if (!file.lines.length) return <p className="px-3 py-2 text-xs text-muted-foreground">{file.change === "deleted" ? "The file was deleted." : "The lines were not recorded."}</p>;
  return (
    <div className="chat-diff" tabIndex={0} role="region" aria-label={`Changes in ${fileName(file.path)}`}>
      {file.lines.map((line, i) => line === "@" ? <div key={i} className="chat-diff-gap" aria-hidden="true">⋯</div> : <div key={i} data-line={line[0]}>{line.slice(1) || " "}</div>)}
      {file.cut && <div className="chat-diff-gap">More lines changed. Open the changes of this agent to see them all.</div>}
    </div>
  );
}

/** A line that opens. What is inside is only made when it is open. `link`: stands between the label and the mark, and opens on its own. */
function Fold({ label, link, className, children, initial = false }: { label: ReactNode; link?: ReactNode; className?: string; children: ReactNode; initial?: boolean }) {
  const [open, setOpen] = useState(initial);
  const id = useId();
  if (link) return (
    <div className={className}>
      <div className="chat-fold" data-open={open}>
        <button type="button" className="chat-fold-part" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{label}</button>
        {link}
        <button type="button" className="chat-fold-part" tabIndex={-1} aria-hidden="true" onClick={() => setOpen(!open)}><IconChevronRight className="chat-fold-mark size-3.5 shrink-0" /></button>
      </div>
      {open && <div id={id}>{children}</div>}
    </div>
  );
  return (
    <div className={className}>
      <button type="button" className="chat-fold" aria-expanded={open} aria-controls={open ? id : undefined} onClick={(e) => { if (e.detail === 0 || !String(getSelection())) setOpen(!open); }}>{label}<IconChevronRight className="chat-fold-mark size-3.5 shrink-0" aria-hidden="true" /></button>
      {open && <div id={id}>{children}</div>}
    </div>
  );
}

export function PlanList({ plan }: { plan: PlanItem[] }) {
  return (
    <ul className="py-1">
      {plan.map((item, i) => {
        const Icon = item.state === "done" ? IconCircleCheck : IconCircle;
        return (
          <li key={i} className={cn("flex items-start gap-2.5 py-1.5 text-[13px]", item.state === "done" && "text-muted-foreground")}>
            <Icon className={cn("mt-px size-[17px] shrink-0", item.state === "done" ? "text-emerald-600 dark:text-emerald-400" : item.state === "doing" ? "text-foreground" : "text-muted-foreground")} aria-hidden="true" />
            <span className={cn("min-w-0 wrap-anywhere", item.state === "doing" && "font-medium")}>{item.text}<span className="sr-only">{item.state === "done" ? ", done" : item.state === "doing" ? ", in progress" : ", to do"}</span></span>
          </li>
        );
      })}
    </ul>
  );
}

function ToolRow({ tool }: { tool: ToolCall }) {
  const { verb, object, mono } = toolLabel(tool);
  const Icon = ICONS[tool.kind];
  const added = tool.files.reduce((n, f) => n + f.added, 0), removed = tool.files.reduce((n, f) => n + f.removed, 0);
  const address = tool.kind === "web" && /^https?:\/\/\S+$/i.test(object) ? object : null;
  const link = address && <WebLink href={address} className="min-w-0 truncate" />;
  const line = (
    <>
      {tool.status === "running" ? <Spinner role="presentation" aria-hidden="true" className="size-4 shrink-0" /> : <Icon className="size-4 shrink-0" aria-hidden="true" />}
      <span className="min-w-0 truncate" title={tool.target ?? undefined}>{verb}{object && !address && <> <span className={cn("text-foreground", mono && "font-mono text-[12px]")}>{object}</span></>}</span>
      {tool.kind === "edit" && <Counts added={added} removed={removed} />}
      {ENDED[tool.status] && <span className={cn("shrink-0 text-xs", tool.status === "failed" && "text-destructive")}>{ENDED[tool.status]}</span>}
    </>
  );
  const showOutput = tool.output && !(tool.kind === "edit" && tool.status === "done");
  if (!tool.command && !showOutput && !tool.files.length && !tool.plan.length) return <div className="chat-fold" data-static="">{line}{link}</div>;
  return (
    <Fold label={line} link={link}>
      <div className="chat-detail">
        {tool.command && <div className="chat-command" data-prompt="">{tool.command}</div>}
        {tool.kind !== "command" && tool.kind !== "edit" && tool.target && tool.target !== object && <p className="text-xs break-all text-muted-foreground">{tool.target}</p>}
        {tool.files.map((file, i) => <div key={i} className="chat-file"><p className="truncate px-3 py-1.5 text-xs text-muted-foreground" title={file.path}>{file.path}</p><DiffLines file={file} /></div>)}
        {tool.plan.length > 0 && <PlanList plan={tool.plan} />}
        {showOutput && <pre className="chat-output" tabIndex={0} aria-label="Output"><LinkedText text={tool.output!} /></pre>}
        {tool.outputCut && <p className="text-xs text-muted-foreground">The middle of this output is left out.</p>}
      </div>
    </Fold>
  );
}

function StepRow({ step }: { step: Step }) {
  if (step.type === "tool") return <ToolRow tool={step.tool} />;
  if (step.type === "thinking") return <Fold label={<><IconBrain className="size-4 shrink-0" aria-hidden="true" /><span className="min-w-0 truncate">{step.text.replace(/[*_`#]/g, "").split("\n").find((l) => l.trim()) ?? "Thinking"}</span></>}><div className="chat-detail"><MessageText text={step.text} className="text-[13px] text-muted-foreground" /></div></Fold>;
  const line = <><IconBell className={cn("size-4 shrink-0", step.failed && "text-destructive")} aria-hidden="true" /><span className="min-w-0 truncate">{step.text}</span></>;
  return step.detail || step.text.length > 90 ? <Fold label={line}><div className="chat-detail"><MessageText text={step.detail ?? step.text} className="text-[13px] text-muted-foreground" /></div></Fold> : <div className="chat-fold" data-static="">{line}</div>;
}

/** What the agent did between two messages: one line, or what it does right now. */
export function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  if (steps.length === 1 && !live) return <StepRow step={steps[0]!} />;
  const failed = steps.some((s) => (s.type === "tool" && s.tool.status === "failed") || (s.type === "note" && s.failed));
  return (
    <Fold label={<>
      {live ? <Spinner role="presentation" aria-hidden="true" className="size-4 shrink-0" /> : failed ? <IconAlertTriangle className="size-4 shrink-0" aria-hidden="true" /> : <IconListCheck className="size-4 shrink-0" aria-hidden="true" />}
      <span className="min-w-0 truncate">{live ? liveLabel(steps) : stepsLabel(steps)}</span>
      {live && steps.length > 1 && <span className="shrink-0 text-xs tabular-nums">{steps.length} steps</span>}
    </>}>
      <ul className="chat-steps">{steps.map((step) => <li key={step.id}><StepRow step={step} /></li>)}</ul>
    </Fold>
  );
}

/** The files a finished turn changed. */
export function ChangedFiles({ files }: { files: FileChange[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, 5);
  return (
    <section aria-label="Changed files" className={cn(CARD, "overflow-hidden")}>
      <header className="flex items-center gap-2 px-3.5 py-2.5 text-[13px]"><h3 className="flex-1 font-medium">{files.length === 1 ? "1 file changed" : `${files.length} files changed`}</h3><Counts added={files.reduce((n, f) => n + f.added, 0)} removed={files.reduce((n, f) => n + f.removed, 0)} /></header>
      <ul className="border-t border-border">
        {shown.map((file) => (
          <li key={file.path} className="border-b border-border last:border-b-0">
            <Fold className="chat-file-row" label={<><span className="min-w-0 truncate text-foreground" title={file.path}>{fileName(file.path)}</span><span className="min-w-0 flex-1 truncate text-xs">{file.change === "edited" ? file.path.replace(/[\\/][^\\/]*$/, "") : { added: "New file", deleted: "Deleted", renamed: "Renamed" }[file.change]}</span><Counts added={file.added} removed={file.removed} /></>}><DiffLines file={file} /></Fold>
          </li>
        ))}
      </ul>
      {!all && files.length > 5 && <button type="button" className="chat-more" onClick={() => setAll(true)}>Show {files.length - 5} more</button>}
    </section>
  );
}

/** A question the agent asked in its own terminal. Floq only knows the answer once it is given there. */
export function QuestionCard({ tool, live, onOpen }: { tool: ToolCall; live: boolean; onOpen: () => void }) {
  const open = tool.status === "running" && live;
  return (
    <section aria-label="Question from the agent" className={cn(CARD, "p-4")}>
      {tool.questions.map((q, i) => (
        <div key={i} className={i ? "mt-4" : ""}>
          <h3 className="text-sm font-semibold wrap-anywhere">{q.question}</h3>
          {q.answer ? <p className="mt-1.5 flex items-start gap-2 text-[13px]"><IconCircleCheck className="mt-px size-[17px] shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" /><span className="min-w-0 wrap-anywhere">{q.answer}</span></p>
            : <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13px] text-muted-foreground">{q.options.map((o) => <li key={o}>{o}</li>)}</ul>}
        </div>
      ))}
      {open ? <div className="mt-3.5 flex flex-wrap items-center gap-3"><Button type="button" size="sm" onClick={onOpen}><IconExternalLink aria-hidden="true" />Answer in the terminal</Button></div>
        : !tool.questions.some((q) => q.answer) && <p className="mt-2.5 text-xs text-muted-foreground">{tool.status === "done" ? "Answered" : "Not answered"}</p>}
    </section>
  );
}

/** A plan the agent wants to follow. */
export function ProposalCard({ tool, live, onOpen }: { tool: ToolCall; live: boolean; onOpen: () => void }) {
  const waits = tool.status === "running" && live;
  return (
    <section aria-label="Proposed plan" className={cn(CARD, "p-4")}>
      <header className="mb-2 flex items-center gap-2 text-xs text-muted-foreground"><IconListCheck className="size-4" aria-hidden="true" /><h3 className="flex-1 font-medium">Proposed plan</h3><span>{waits ? "Waiting for you" : tool.status === "done" ? "Approved" : "Not approved"}</span></header>
      <MessageText text={tool.output ?? ""} />
      {waits && <Button type="button" size="sm" className="mt-3.5" onClick={onOpen}><IconExternalLink aria-hidden="true" />Review in the terminal</Button>}
    </section>
  );
}

export function PlanCard({ plan }: { plan: PlanItem[] }) {
  return (
    <section aria-label="Plan" className={cn(CARD, "px-3.5 py-1.5")}>
      <header className="flex items-center gap-2 pt-1 text-xs text-muted-foreground"><h3 className="flex-1 font-medium">Plan</h3><span className="tabular-nums">{plan.filter((p) => p.state === "done").length} of {plan.length}</span></header>
      <PlanList plan={plan} />
    </section>
  );
}

export function Notice({ level, text, detail }: { level: "info" | "error"; text: string; detail: string | null }) {
  const Icon = level === "error" ? IconCircleX : IconInfoCircle;
  const line = <><Icon className={cn("size-4 shrink-0", level === "error" && "text-destructive")} aria-hidden="true" /><span className={cn("min-w-0 wrap-anywhere", level === "error" && "text-foreground")}>{text}</span></>;
  return detail ? <Fold label={line}><div className="chat-detail"><pre className="chat-output" tabIndex={0} aria-label="Output">{detail}</pre></div></Fold> : <div className="chat-fold" data-static="">{line}</div>;
}

import { useRef, useState } from "react";
import { toast } from "sonner";
import { confirmAutoApprove } from "@/components/agents/auto-approve-confirm";
import SetupAgentsDialog from "@/components/agents/setup-agents-dialog";
import { useUsableProviders } from "@/components/agents/use-usable-providers";
import { withPaths, type Attachment } from "@/components/canvas/canvas-send";
import { titleFromMessage } from "@/lib/bots";
import { inboxMemory, sentMessage } from "@/lib/inbox-store";
import { formatModelDecision } from "@/lib/model-decision";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { AgentProviderId, Bot, CreateSessionInput, SessionSummary } from "@/lib/runtime/types";

export interface StartRequest { bot: Bot; /** Only where the user starts it inside a project. */ projectId?: string; workspaceId?: string | null; isolated?: boolean; /** Only this chat runs on something else than the bot does. */ provider?: AgentProviderId; model?: string | null; message: string; attachments?: Attachment[]; onProgress?: (id: string, fraction: number) => void }

/**
 * Starts a conversation with a bot: provider set up first if needed, then the one-time auto-approve question, then the session.
 * Render `setup` next to the caller's own content. `error` keeps the last failure until the next try.
 */
export function useStartConversation(onStarted: (session: SessionSummary, request: StartRequest) => void) {
    const { client, upsertSession, refresh } = useRuntime();
    const { usable, loading } = useUsableProviders();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [waiting, setWaiting] = useState<StartRequest | null>(null);
    const running = useRef(false);

    async function run(request: StartRequest) {
        if (!client || running.current) return;
        running.current = true;
        setBusy(true);
        setError(null);
        let message = request.message.trim();
        const provider = request.provider ?? request.bot.provider;
        try {
            if (!(await confirmAutoApprove(client, provider))) return;
            // A bot belongs to no project: it goes to whichever the work is in.
            // Model, effort and recruiting come from the bot, read by the runtime.
            const input: CreateSessionInput = { provider, botId: request.bot.id };
            if (request.model) input.model = request.model;
            if (request.projectId) { input.projectId = request.projectId; input.specKit = true; }
            if (request.workspaceId) input.workspaceId = request.workspaceId;
            if (request.isolated) input.isolated = true;
            const paths: string[] = [];
            for (const item of request.attachments ?? []) {
                if (!item.blob) throw new Error("Choose the file again to attach it.");
                const uploaded = await client.uploadSessionAttachmentStream(null, item.blob, item.name,
                    (loaded, total) => request.onProgress?.(item.id, loaded / Math.max(1, total || item.size)));
                paths.push(uploaded.path);
                request.onProgress?.(item.id, 1);
            }
            if (message || paths.length) {
                input.title = titleFromMessage(message || request.attachments?.[0]?.name || "");
                message = withPaths(message, paths);
                input.prompt = message;
            }
            const session = await client.createSession(input);
            // The first message goes in with the start: the conversation has to record it, as it does for every later one.
            // The chat opens with it already there, instead of an empty page until the list arrives.
            if (message) {
                const saved = await client.recordAgentInboxMessage(session.id, message).catch(() => undefined);
                inboxMemory.chats.set(session.id, { provider: session.provider, messages: [sentMessage(message, saved?.message)] });
            }
            upsertSession(session);
            if (session.modelDecision) toast.info(formatModelDecision(session.modelDecision));
            onStarted(session, request);
            void refresh();
        } catch (reason) {
            setError(errorMessage(reason));
        } finally {
            running.current = false;
            setBusy(false);
        }
    }

    function start(request: StartRequest) {
        if (!loading && !usable.includes(request.provider ?? request.bot.provider)) setWaiting(request);
        else void run(request);
    }

    const setup = <SetupAgentsDialog open={waiting !== null} onOpenChange={(open) => { if (!open) setWaiting(null); }} preferred={waiting?.provider ?? waiting?.bot.provider ?? "claude"} onContinue={() => { if (waiting) void run(waiting); }} />;
    return { start, busy, error, setup };
}

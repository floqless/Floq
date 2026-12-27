import { useState } from "react";
import { askConfirm } from "@/components/ui/ask-dialog";
import { toast } from "@/components/ui/sonner";
import { RuntimeError } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { AgentProviderId, SessionSummary } from "@/lib/runtime/types";
import { ModelPicker } from "./model-picker";
import { PROVIDER_LABEL, ProviderIcon } from "./provider";

/**
 * Model and provider of a running chat. Another model of the same provider goes on with the same conversation; another
 * provider gets the whole chat to read first, and the messages stay on screen.
 */
export function SessionModelPicker({ session, name }: { session: SessionSummary; name: string }) {
  const { client, info, upsertSession, refresh } = useRuntime();
  const [busy, setBusy] = useState(false);
  const can = (capability: string) => Boolean(info?.server.capabilities?.includes(capability));
  if (session.provider === "shell") return null;
  const from = session.provider;
  if (session.archived || !can("session-provider-switch")) return <span className="ml-auto flex min-w-0 items-center gap-1.5"><ProviderIcon provider={from} /><span className="truncate">{PROVIDER_LABEL[from]}{session.model && ` · ${session.model}`}</span></span>;

  async function change(provider: AgentProviderId, model: string | null, label: string) {
    if (!client || busy) return;
    const moves = provider !== from;
    const target = moves ? `${PROVIDER_LABEL[provider]}${model ? `, ${label}` : ""}` : label;
    let force = session.state === "starting" || session.activity === "working";
    const ask = (working: boolean) => askConfirm({
      title: moves ? `Move this chat to ${PROVIDER_LABEL[provider]}?` : `Switch to ${label} now?`,
      description: [moves && `${name} goes on in the same folder with ${target}. It reads this whole chat first, and your messages stay here.`, working && `${name} is still working: ${moves ? "what it does now is cut off, and it picks that up again." : "what it does now is cut off. Send a message to go on."}`].filter(Boolean).join(" "),
      actionLabel: moves ? "Move chat" : "Switch now", destructive: working, enterConfirms: !working,
    });
    if (force && !can("session-provider-switch-force")) { toast.error(`${name} is still working`, { description: "Change the model when it is done." }); return; }
    if ((moves || force) && !(await ask(force))) return;
    setBusy(true);
    try {
      for (;;) {
        try {
          upsertSession(await client.switchAgentProvider(session.id, { provider, model, ...(force ? { force: true } : {}) }));
          toast.success(moves ? `${name} now runs on ${target}` : `${name} now uses ${label}`);
          break;
        } catch (error) {
          // The runtime reads the turn live, so it can know of work the list does not show yet.
          if (force || !(error instanceof RuntimeError) || error.code !== "session_busy" || !can("session-provider-switch-force")) throw error;
          if (!(await ask(true))) break;
          force = true;
        }
      }
    } catch (error) {
      toast.error(moves ? `Could not move the chat to ${PROVIDER_LABEL[provider]}` : "Could not change the model", { description: errorMessage(error) });
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  return <ModelPicker provider={from} model={session.model} busy={busy} onPick={(p, m, label) => void change(p, m, label)}
    sameProviderNote={can("session-model-switch") ? undefined : "Update the runtime to change the model inside a chat."} />;
}

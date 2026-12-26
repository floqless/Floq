import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { ModelRoutingSettings, ModelRoutingUpdate } from "@/lib/runtime/types";

/** In `info.server.capabilities` when the runtime has GET and PUT /v1/model-routing. */
export const MODEL_ROUTING_CAPABILITY = "model-routing";
export const hasModelRouting = (capabilities: readonly string[] | undefined | null): boolean => !!capabilities?.includes(MODEL_ROUTING_CAPABILITY);

interface State { client: RuntimeClient | null; settings: ModelRoutingSettings | null; error: string }
let state: State = { client: null, settings: null, error: "" };
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach((fn) => fn()); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

async function load(client: RuntimeClient): Promise<void> {
  set({ client, settings: state.client === client ? state.settings : null, error: "" });
  try {
    const settings = await client.modelRouting();
    if (state.client === client) set({ client, settings, error: "" });
  } catch (error) {
    if (state.client === client) set({ ...state, error: errorMessage(error) });
  }
}

/** The user's model routing settings, shared by the screens that show them. Not `supported` on an older runtime. */
export function useModelRouting() {
  const { client, info } = useRuntime();
  const supported = !!client && hasModelRouting(info?.server?.capabilities);
  const current = useSyncExternalStore(subscribe, () => state);
  useEffect(() => { if (client && supported && state.client !== client) void load(client); }, [client, supported]);
  const retry = useCallback(() => { if (client) void load(client); }, [client]);
  const save = useCallback(async (update: ModelRoutingUpdate) => {
    if (!client) throw new Error("Not signed in");
    const settings = await client.setModelRouting(update);
    set({ client, settings, error: "" });
  }, [client]);
  const mine = supported && current.client === client;
  return { supported, settings: mine ? current.settings : null, error: mine ? current.error : "", retry, save };
}

export const useModelRoutingActive = (): boolean => useModelRouting().settings?.enabled === true;

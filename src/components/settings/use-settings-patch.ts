import { useCallback, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage, useClient } from "@/lib/runtime/store";
import type { SettingsPatch, UserSettings } from "@/lib/runtime/types";
import { createSettingsSaver, type SettingsSaver } from "@/lib/settings-save";

/** New settings, or a change to whatever they are by then. */
export type SettingsChange = (next: UserSettings | ((now: UserSettings) => UserSettings)) => void;

/** For the owner of the state: the setter its sections change the settings through. */
export function useSettingsChange(set: Dispatch<SetStateAction<UserSettings | null>>): SettingsChange {
    return useCallback((next) => set((now) => (typeof next !== "function" ? next : now && next(now))), [set]);
}

/** One per client: Settings and Permissions may save the same field. */
const savers = new WeakMap<RuntimeClient, SettingsSaver<UserSettings>>();
function saverOf(client: RuntimeClient) {
    let saver = savers.get(client);
    if (!saver) savers.set(client, saver = createSettingsSaver<UserSettings>());
    return saver;
}

type Update = SettingsPatch & Partial<UserSettings>;

/** Optimistic save of some fields. A failure takes back only those fields, and rejects. */
export function useSettingsSave(settings: UserSettings, onChange: SettingsChange) {
    const client = useClient();
    return (update: Update) => saverOf(client).save(update as Partial<UserSettings>, settings, () => client.updateSettings(update), onChange);
}

/** The same, telling the user when the server rejects it. */
export function useSettingsPatch(settings: UserSettings, onChange: SettingsChange) {
    const save = useSettingsSave(settings, onChange);
    return async function patch(update: Update) {
        try { await save(update); } catch (e) { toast.error("Could not save settings", { description: errorMessage(e) }); }
    };
}

export type PatchSettings = ReturnType<typeof useSettingsPatch>;

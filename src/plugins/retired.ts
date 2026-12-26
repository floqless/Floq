// Former plugins an older runtime or an old install may still name. The app never loads or lists them.
// Relative imports only (runs under plain node tests).
import { LEGACY_WHATSAPP_PLUGIN_ID } from "../lib/view-visibility.ts";

/** Jev model routing is part of Floq now: Settings > Model routing. */
export const JEV_ROUTER_PLUGIN_ID = "jev-router";
export const RETIRED_PLUGIN_IDS: readonly string[] = [LEGACY_WHATSAPP_PLUGIN_ID, JEV_ROUTER_PLUGIN_ID];
export const isRetiredPlugin = (id: string): boolean => RETIRED_PLUGIN_IDS.includes(id);

/** The WhatsApp plugin and server that Floq once had. An install may still hold its package, settings and notifications: they are left alone and ignored. */
export const LEGACY_WHATSAPP_PLUGIN_ID = "waha";
/** Jev model routing was a plugin with this id. It is a core feature now (`modelRouting/`), which still keeps its settings and keys under it. */
export const JEV_ROUTER_PLUGIN_ID = "jev-router";

/** Ids that are no longer plugins: the host never loads or lists one, and nothing can be installed under them. */
export const RETIRED_PLUGIN_IDS: readonly string[] = [LEGACY_WHATSAPP_PLUGIN_ID, JEV_ROUTER_PLUGIN_ID];
export const retiredPluginId = (id: string): boolean => RETIRED_PLUGIN_IDS.includes(id);

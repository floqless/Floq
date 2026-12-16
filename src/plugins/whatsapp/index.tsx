import { defineUiPlugin, type PluginViewProps } from "@/plugins/sdk";
import type { ComponentType } from "react";
import BubblesDemo from "./demo-bubbles";
import InboxView from "./inbox-view";
import MoreDemo from "./more-demo";
import PeopleDemo from "./people-demo";
import SessionDemo from "./session-demo";
import SettingsPanel from "./settings-panel";

/** Unified Inbox (WhatsApp conversations + Floq agent messages, decisions, approvals and notifications) plus a settings panel. */
// ?demo=<area> mounts a stand-in screen of one area's components: the browser harness of Floq's e2e specs uses it, the app never sets it.
const DEMOS: Record<string, ComponentType<PluginViewProps>> = { people: PeopleDemo, more: MoreDemo, session: SessionDemo, bubbles: BubblesDemo as ComponentType<PluginViewProps> };
const View = (p: PluginViewProps) => { const Demo = DEMOS[new URLSearchParams(location.search).get("demo") ?? ""] ?? InboxView; return <Demo {...p} />; };
export default defineUiPlugin({ views: { inbox: View }, viewMeta: { inbox: { label: "Inbox", icon: "IconInbox" } }, settingsPanel: SettingsPanel });

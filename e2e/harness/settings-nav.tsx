// Open/section/view state for harnesses that show Settings. Links resolve with the app's own function, as in src/lib/runtime/store.tsx (openSettings).
import React, { useState } from "react";
import { setTitlebarSlot } from "@/lib/titlebar-slot";
import PermissionsPage from "@/components/permissions/permissions-page";
import { requestSettingFocus } from "@/lib/settings-index";
import { resolveSettings } from "@/lib/settings-routes";

export function useSettingsNav({ open = false, section = "account" }: { open?: boolean; section?: string } = {}) {
  const [settingsOpen, setSettingsOpen] = useState(open);
  const [settingsSection, setSettingsSection] = useState(section);
  const [view, setView] = useState("home");
  const navigate = (next: string) => setView(next);
  const openSettings = (id?: string) => {
    if (id) {
      const route = resolveSettings(id);
      if (route.kind === "view") { setSettingsOpen(false); if (route.row) requestSettingFocus(route.row); setView(route.view); return; }
      if (route.row) requestSettingFocus(route.row);
      setSettingsSection(route.section);
    }
    setSettingsOpen(true);
  };
  return { settingsOpen, setSettingsOpen, settingsSection, openSettings, navigate, view };
}

/** The Permissions page when a link leads there; the harnesses have no other view. */
export const PermissionsView = ({ view }: { view: string }) => (view === "permissions" ? <div className="fixed inset-0 overflow-y-auto"><div ref={setTitlebarSlot} className="h-10" /><PermissionsPage /></div> : null);

/** What the Permissions page reads, for a harness client. */
export const permissionsClient = {
  standingApprovals: async () => [],
  agUiTokens: async () => [],
  claudeConnectors: async () => ({ diagnostics: [], connectors: [], fetchedAt: "" }),
  secrets: async () => [],
  skills: async () => ({ skills: [], homeScanned: true }),
  mcpServers: async () => ({ servers: [] }),
};

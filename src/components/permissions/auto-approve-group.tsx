import type { ReactNode } from "react";
import { SettingRow } from "@/components/settings/ui";
import type { PatchSettings } from "@/components/settings/use-settings-patch";
import { ACP_RELEASED, type UserSettings } from "@/lib/runtime/types";
import { StateSwitch } from "./permissions-group";

/** The widest permission: which kinds of agent run without a prompt. Rows of the "Without asking" group. */
export default function AutoApproveRows({ settings, patch }: { settings: UserSettings; patch: PatchSettings }) {
    const control = (id: string, checked: boolean, save: (next: boolean) => Parameters<PatchSettings>[0]): ReactNode =>
        <StateSwitch id={id} checked={checked} on="Without asking" off="Asks first" onChange={(next) => void patch(save(next))} />;
    return (
        <>
            <SettingRow settingId="agents-claude-auto-approve" label="Claude runs without asking" htmlFor="claude-auto"
                description={<>Starts Claude Code with <code>--dangerously-skip-permissions</code>.</>}>
                {control("claude-auto", settings.claudeAutoApprove, (v) => ({ claudeAutoApprove: v }))}
            </SettingRow>
            <SettingRow settingId="agents-codex-auto-approve" label="Codex runs without asking" htmlFor="codex-auto"
                description={<>Starts Codex with <code>--dangerously-bypass-approvals-and-sandbox</code>: no approval and no sandbox.</>}>
                {control("codex-auto", settings.codexAutoApprove, (v) => ({ codexAutoApprove: v }))}
            </SettingRow>
            <SettingRow settingId="agents-opencode-auto-approve" label="OpenCode runs without asking" htmlFor="opencode-auto"
                description={<>Starts OpenCode with <code>--auto</code>: it approves anything that is not explicitly denied.</>}>
                {control("opencode-auto", settings.opencodeAutoApprove ?? true, (v) => ({ opencodeAutoApprove: v }))}
            </SettingRow>
            <SettingRow settingId="agents-antigravity-auto-approve" label="Antigravity runs without asking" htmlFor="antigravity-auto"
                description={<>Starts Antigravity with <code>--dangerously-skip-permissions</code>.</>}>
                {control("antigravity-auto", settings.antigravityAutoApprove ?? true, (v) => ({ antigravityAutoApprove: v }))}
            </SettingRow>
            {/* Also shown when it was turned on before, so it can be turned off. */}
            {(ACP_RELEASED || settings.acpAutoApprove) && <SettingRow settingId="agents-acp-auto-approve" label="ACP agents run without asking" htmlFor="acp-auto"
                description="When an ACP agent asks, picks the option that looks like allow. If there is none, the agent still asks you. Off by default.">
                {control("acp-auto", settings.acpAutoApprove ?? false, (v) => ({ acpAutoApprove: v }))}
            </SettingRow>}
        </>
    );
}

/** Honest about what it is: a rule in the agents' instructions, not a gate. Needs no settings, so it shows even when they fail to load. */
export function ToldToAskRow() {
    return (
        <SettingRow settingId="agents-approval" label="Pushing, merging and deploying"
            description="Floq tells agents to ask you before they push, merge, deploy or delete remote data. It does not block an agent that ignores this. Each answer covers one exact action for one agent and expires, and another agent saying that you approved is never accepted.">
            <span className="text-xs text-muted-foreground">Told to ask</span>
        </SettingRow>
    );
}

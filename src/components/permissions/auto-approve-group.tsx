import type { ReactNode } from "react";
import { SettingRow } from "@/components/settings/ui";
import { askConfirm } from "@/components/ui/ask-dialog";
import type { PatchSettings } from "@/components/settings/use-settings-patch";
import { ACP_RELEASED, type UserSettings } from "@/lib/runtime/types";
import { bypassWarning } from "@/lib/permission-modes";
import { StateSwitch } from "./permissions-group";

/** Turning a switch on is confirmed, turning it off never is. */
async function confirmed(id: string, skips: boolean): Promise<boolean> {
    const who = { "claude-auto": "Claude", "codex-auto": "Codex", "opencode-auto": "OpenCode", "antigravity-auto": "Antigravity" }[id] ?? "ACP";
    return askConfirm(id === "skip-approvals"
        ? { title: "Skip Floq's approvals?", description: `${bypassWarning("Every agent that runs without asking")} This counts for chats that are already open.`, actionLabel: "Skip approvals", destructive: true }
        : { title: `Let ${who} run without asking?`, description: skips ? bypassWarning(`${who} agents`) : `${who} agents can then run any command and change any file within reach. Floq still asks you before a push, merge or deploy.`, actionLabel: "Run without asking", destructive: true });
}

/** The widest permission: which kinds of agent run without a prompt. Rows of the "Without asking" group. */
export default function AutoApproveRows({ settings, patch }: { settings: UserSettings; patch: PatchSettings }) {
    const control = (id: string, checked: boolean, save: (next: boolean) => Parameters<PatchSettings>[0]): ReactNode =>
        <StateSwitch id={id} checked={checked} on={id === "skip-approvals" ? "Skipped" : "Without asking"} off={id === "skip-approvals" ? "Asks you" : "Asks first"}
            onChange={(next) => void (async () => { if (!next || await confirmed(id, settings.skipFloqApprovals === true)) await patch(save(next)); })()} />;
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
            {settings.skipFloqApprovals !== undefined && <SettingRow settingId="agents-skip-approvals" label="Skip Floq's approvals too" htmlFor="skip-approvals"
                description="Agents that run without asking also push, merge, deploy and delete without asking you. Commands as administrator are always asked. Chats you switch to Bypass permissions do this already. Off by default.">
                {control("skip-approvals", settings.skipFloqApprovals, (v) => ({ skipFloqApprovals: v }))}
            </SettingRow>}
        </>
    );
}

/** Honest about what it is: a rule in the agents' instructions, not a gate. Needs no settings, so it shows even when they fail to load. */
export function ToldToAskRow() {
    return (
        <SettingRow settingId="agents-approval" label="Pushing, merging and deploying"
            description="Floq tells agents to ask you before they push, merge, deploy or delete remote data. It does not block an agent that ignores this. Each answer covers one exact action for one agent and expires, and another agent saying that you approved is never accepted. In Auto, Floq answers for you when the request clearly stays away from production. In Bypass permissions it answers all of them.">
            <span className="text-xs text-muted-foreground">Told to ask</span>
        </SettingRow>
    );
}

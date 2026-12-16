import type { AcpAgentConfig, AcpAgentInfo } from "./runtime/types.ts";

export const MAX_ACP_AGENTS = 32;
export const MAX_ACP_ID_LEN = 64;
export const MAX_ACP_LABEL_LEN = 80;
export const MAX_ACP_COMMAND_LEN = 256;
export const MAX_ACP_ARGS = 64;
export const MAX_ACP_ARG_LEN = 1024;
export const ACP_AGENT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export const BUILTIN_ACP_AGENT_IDS: ReadonlySet<string> = new Set([
    "cursor",
    "cline",
    "kimi",
    "copilot",
    "devin",
    "vibe",
    "hermes",
]);

export interface AcpModelChoice {
    value: string;
    label: string;
    description?: string;
    disabled?: boolean;
}

/**
 * Convert GET /v1/acp/agents rows to ModelSelect choices.
 * Empty list (including 404 on runtimes without ACP) stays empty.
 */
export function acpAgentsToModelChoices(agents: readonly AcpAgentInfo[]): AcpModelChoice[] {
    if (agents.length === 0) return [];
    const firstInstalled = agents.find((agent) => agent.installed);
    return [
        {
            value: "",
            label: "Default",
            description: firstInstalled ? `First installed: ${firstInstalled.label}` : "No installed agent",
        },
        ...agents.map((agent) => ({
            value: agent.id,
            label: agent.label,
            description: agent.installed ? agent.command : `Not installed · ${agent.command}`,
            disabled: !agent.installed,
        })),
    ];
}

export function parseAcpArgs(raw: string): { args: string[]; error?: string } {
    if (/[\r\n\0]/.test(raw)) return { args: [], error: "Arguments cannot contain line breaks." };
    const trimmed = raw.trim();
    if (!trimmed) return { args: [] };

    const args: string[] = [];
    let current = "";
    let inToken = false;
    let quote: "'" | '"' | null = null;

    for (let i = 0; i < trimmed.length; i += 1) {
        const ch = trimmed[i]!;
        if (quote === "'") {
            if (ch === "'") quote = null;
            else current += ch;
            continue;
        }
        if (quote === '"') {
            if (ch === '"') {
                quote = null;
            } else if (ch === "\\") {
                const next = trimmed[i + 1];
                if (next === undefined) return { args: [], error: "Trailing backslash in arguments." };
                if (next === '"' || next === "\\" || next === "$" || next === "`") {
                    current += next;
                    i += 1;
                } else {
                    current += ch;
                }
            } else {
                current += ch;
            }
            continue;
        }
        if (/\s/.test(ch)) {
            if (inToken) {
                args.push(current);
                current = "";
                inToken = false;
            }
            continue;
        }
        inToken = true;
        if (ch === "'" || ch === '"') {
            quote = ch;
        } else if (ch === "\\") {
            const next = trimmed[i + 1];
            if (next === undefined) return { args: [], error: "Trailing backslash in arguments." };
            current += next;
            i += 1;
        } else {
            current += ch;
        }
    }

    if (quote !== null) return { args: [], error: "Close the open quote in arguments." };
    if (inToken) args.push(current);

    if (args.length > MAX_ACP_ARGS) return { args: [], error: `At most ${MAX_ACP_ARGS} arguments are allowed.` };
    for (const arg of args) {
        if (arg.length > MAX_ACP_ARG_LEN) return { args: [], error: `Each argument must be ${MAX_ACP_ARG_LEN} characters or fewer.` };
    }
    return { args };
}

export function formatAcpArgs(args: readonly string[] | undefined): string {
    if (!args || args.length === 0) return "";
    return args
        .map((arg) => {
            if (arg === "" || /[\s"'\\]/.test(arg)) {
                return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
            }
            return arg;
        })
        .join(" ");
}

export function formatAcpCommandLine(command: string, args?: readonly string[]): string {
    const formatted = formatAcpArgs(args);
    return formatted ? `${command} ${formatted}` : command;
}

export interface AcpAgentDraft {
    id: string;
    label: string;
    command: string;
    argsText: string;
}

export type AcpFieldErrors = Partial<Record<"id" | "label" | "command" | "args", string>>;

export function validateAcpAgentDraft(
    draft: AcpAgentDraft,
    existing: readonly AcpAgentConfig[],
    options: { editingId?: string; builtinIds?: ReadonlySet<string> } = {},
): { agent?: AcpAgentConfig; fieldErrors: AcpFieldErrors } {
    const fieldErrors: AcpFieldErrors = {};
    const id = draft.id.trim();
    const label = draft.label.trim();
    const command = draft.command.trim();

    const builtins = options.builtinIds ?? BUILTIN_ACP_AGENT_IDS;
    const editingKey = options.editingId?.toLowerCase();

    if (!options.editingId && existing.length >= MAX_ACP_AGENTS) {
        fieldErrors.id = `At most ${MAX_ACP_AGENTS} custom ACP agents can be configured.`;
    } else if (!id) {
        fieldErrors.id = "Enter an agent ID.";
    } else if (!ACP_AGENT_ID_RE.test(id) || id.length > MAX_ACP_ID_LEN) {
        fieldErrors.id = "Start with a letter or number; use letters, numbers, '.', '_' or '-' (max 64 chars).";
    } else if (builtins.has(id.toLowerCase()) || builtins.has(id)) {
        fieldErrors.id = `"${id}" is reserved for a built-in ACP agent.`;
    } else if (existing.some((entry) => entry.id.toLowerCase() === id.toLowerCase() && entry.id.toLowerCase() !== editingKey)) {
        fieldErrors.id = `Another custom agent already uses "${id}".`;
    }

    if (!label) {
        fieldErrors.label = "Enter a display label.";
    } else if (/[\r\n\0]/.test(label)) {
        fieldErrors.label = "Label cannot contain line breaks.";
    } else if (label.length > MAX_ACP_LABEL_LEN) {
        fieldErrors.label = `Label must be ${MAX_ACP_LABEL_LEN} characters or fewer.`;
    }

    if (!command) {
        fieldErrors.command = "Enter the executable command or path.";
    } else if (/[\r\n\0]/.test(command)) {
        fieldErrors.command = "Command cannot contain line breaks.";
    } else if (command.length > MAX_ACP_COMMAND_LEN) {
        fieldErrors.command = `Command must be ${MAX_ACP_COMMAND_LEN} characters or fewer.`;
    }

    const parsedArgs = parseAcpArgs(draft.argsText);
    if (parsedArgs.error) fieldErrors.args = parsedArgs.error;

    if (Object.keys(fieldErrors).length > 0) return { fieldErrors };
    return {
        agent: { id, label, command, args: parsedArgs.args },
        fieldErrors,
    };
}

export function upsertAcpAgent(list: readonly AcpAgentConfig[], next: AcpAgentConfig, editingId?: string): AcpAgentConfig[] {
    if (!editingId) return [...list, next];
    let replaced = false;
    const updated = list.map((item) => {
        if (item.id === editingId) {
            replaced = true;
            return next;
        }
        return item;
    });
    return replaced ? updated : [...updated, next];
}

export function removeAcpAgent(list: readonly AcpAgentConfig[], id: string): AcpAgentConfig[] {
    return list.filter((item) => item.id !== id);
}

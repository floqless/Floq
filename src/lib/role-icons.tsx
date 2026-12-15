import type { ComponentType, CSSProperties } from "react";
import { IconCode, IconCrown, IconEyeCheck, IconFileDescription, IconFlask, IconListCheck, IconSparkles, IconSubtask, IconUserCircle } from "@tabler/icons-react";

type RoleIcon = ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

/** Single source of truth for role icons/labels; reuse in every role-facing UI. */
export const GENERALIST_ROLE = "generalist";

const ICONS: Record<string, RoleIcon> = {
    generalist: IconSparkles,
    specifier: IconFileDescription,
    planner: IconListCheck,
    implementer: IconCode,
    reviewer: IconEyeCheck,
    tester: IconFlask,
    orchestrator: IconCrown,
    subagent: IconSubtask,
};

const LABELS: Record<string, string> = {
    generalist: "Generalist",
    specifier: "Specifier",
    planner: "Planner",
    implementer: "Implementer",
    reviewer: "Reviewer",
    tester: "Tester",
    orchestrator: "Orchestrator",
    subagent: "Subagent",
};

/**
 * Per-role window colour (header strip/tint and role chip). The provider keeps border, icon and cursor.
 * >= 4.5:1 as text on the card and on its own tint (checked by e2e/provider-window-theme.spec.ts).
 */
export const ROLE_COLORS: Record<string, { light: string; dark: string }> = {
    generalist: { light: "#52606D", dark: "#AEBBC8" },
    orchestrator: { light: "#6D28D9", dark: "#B7A1FB" }, // violet, like the canvas recruit wire
    specifier: { light: "#4338CA", dark: "#A5B4FC" },
    planner: { light: "#855300", dark: "#EBC15C" },
    implementer: { light: "#0E6A8A", dark: "#5CCBEA" },
    reviewer: { light: "#B01E5A", dark: "#F595B8" },
    tester: { light: "#3D6B0F", dark: "#A3D468" },
    researcher: { light: "#7C4A2D", dark: "#D9AE8E" },
};

/** Spread onto a session window; no role means the header keeps the provider colour. Custom roles read as generalist. */
export function roleThemeProps(roleId: string | null | undefined): { "data-role"?: string; style?: CSSProperties } {
    if (!roleId) return {};
    const color = ROLE_COLORS[roleId.toLowerCase()] ?? ROLE_COLORS.generalist;
    return { "data-role": roleId, style: { "--role-light": color.light, "--role-dark": color.dark } as CSSProperties };
}

/** Icon component for a role id; unknown/custom roles get a neutral fallback. */
export function roleIcon(roleId: string | null | undefined): RoleIcon {
    return (roleId && ICONS[roleId.toLowerCase()]) || (roleId ? IconUserCircle : IconSparkles);
}

/** Display label: the runtime preset label when given, else a known label, else Title Case of the id. */
export function roleLabel(roleId: string | null | undefined, presetLabel?: string | null): string {
    if (presetLabel) return presetLabel;
    if (!roleId) return LABELS.generalist;
    const known = LABELS[roleId.toLowerCase()];
    if (known) return known;
    return roleId.replace(/[-_]+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());
}

export function RoleGlyph({ roleId, size = 16, className }: { roleId: string | null | undefined; size?: number; className?: string }) {
    const Icon = roleIcon(roleId);
    return <Icon size={size} className={className} aria-hidden="true" />;
}

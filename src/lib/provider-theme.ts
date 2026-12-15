import type { ComponentType, CSSProperties } from "react";
import { IconTerminal2 } from "@tabler/icons-react";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import IconBrandCodex from "@/components/ui/brand/IconBrandCodex";
import IconBrandOpencode from "@/components/ui/brand/IconBrandOpencode";
import IconBrandAntigravity from "@/components/ui/brand/IconBrandAntigravity";

/**
 * Single source of truth for per-provider window identity: accent, header tint, terminal colours and icon.
 * CSS cannot import TS, so the accents are mirrored in the "PROVIDER THEMES" block of src/index.css
 * (e2e/provider-window-theme.spec.ts fails when the two drift). Accent muted (card rim), header tint
 * and UI selection are color-mix()es of the accent, defined there.
 * Accents are >= 4.5:1 as text on their surface and on the header tint.
 * To add a provider: add it here, then add its light and dark lines to that CSS block.
 */
export type ProviderThemeMode = "light" | "dark";
export interface ProviderPalette {
    /** Icons, selection border, key text on the surface. */
    accent: string;
    /** Text drawn on a filled accent. */
    accentForeground: string;
}
export interface ProviderTheme {
    id: string;
    label: string;
    icon: ComponentType<{ className?: string; style?: CSSProperties }>;
    /** "neutral" keeps the header strip black/white and leaves the accent to lines and icons. */
    headerTint: "accent" | "neutral";
    light: ProviderPalette;
    dark: ProviderPalette;
}

export const PROVIDER_THEMES: Record<string, ProviderTheme> = {
    claude: { id: "claude", label: "Claude Code", icon: IconBrandClaude, headerTint: "accent", light: { accent: "#B4502C", accentForeground: "#FFFFFF" }, dark: { accent: "#E08A6A", accentForeground: "#1A0E08" } },
    codex: { id: "codex", label: "Codex", icon: IconBrandCodex, headerTint: "neutral", light: { accent: "#0A7C61", accentForeground: "#FFFFFF" }, dark: { accent: "#2FBF9A", accentForeground: "#04130F" } },
    opencode: { id: "opencode", label: "OpenCode", icon: IconBrandOpencode, headerTint: "accent", light: { accent: "#7A3FC4", accentForeground: "#FFFFFF" }, dark: { accent: "#B58AF0", accentForeground: "#150A24" } },
    antigravity: { id: "antigravity", label: "Antigravity", icon: IconBrandAntigravity, headerTint: "accent", light: { accent: "#1765CC", accentForeground: "#FFFFFF" }, dark: { accent: "#8AB4F8", accentForeground: "#07111F" } },
    shell: { id: "shell", label: "Terminal", icon: IconTerminal2, headerTint: "accent", light: { accent: "#5F6673", accentForeground: "#FFFFFF" }, dark: { accent: "#A1A1A6", accentForeground: "#000000" } },
};

/** Unknown providers fall back to the app accent (CSS keeps --primary-text as the default). */
export function getProviderTheme(provider: string): ProviderTheme | undefined {
    return PROVIDER_THEMES[provider];
}

/** Spread onto an element: `<div {...providerThemeProps(session.provider)}>`; CSS then exposes --provider-*. */
export function providerThemeProps(provider: string): { "data-provider": string } {
    return { "data-provider": provider };
}

const rgba = (hex: string, alpha: number) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
};

/** xterm needs concrete colours: cursor and selection taken from the accent. The ANSI palette is not touched. */
export function providerTerminalColors(provider: string, mode: ProviderThemeMode) {
    const accent = PROVIDER_THEMES[provider]?.[mode].accent;
    if (!accent) return undefined;
    return {
        cursor: accent,
        selectionBackground: rgba(accent, mode === "dark" ? 0.38 : 0.24),
        selectionInactiveBackground: rgba(accent, mode === "dark" ? 0.24 : 0.14),
    };
}

/** Tailwind-friendly class fragments backed by the CSS variables (fall back to app accent). */
export const providerClass = {
    text: "text-(--provider-accent)",
    selectedBorder: "border-(--provider-accent)",
    rim: "border-(--provider-rim)",
    tint: "bg-(--provider-tint)",
    selection: "bg-(--provider-selection)",
} as const;

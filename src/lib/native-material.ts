import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTheme } from "next-themes";

/** A native window material the shell can apply (src-tauri `set_native_material`). */
export type NativeMaterial = "mica" | "acrylic" | "vibrancy" | "none";
/** The user-facing preference (src/lib/material-preference.ts). */
export type MaterialChoice = "mica" | "acrylic" | "solid";

function normalize(value: unknown): NativeMaterial {
  return value === "mica" || value === "acrylic" || value === "vibrancy" ? value : "none";
}

// --- What this platform supports: Win11 [mica, acrylic], Win10 >= 1809 [acrylic], macOS [vibrancy], else []. ---
let support: readonly NativeMaterial[] | null = isTauri() ? null : [];
const supportListeners = new Set<() => void>();
if (support === null) {
  void invoke<unknown>("native_material_support")
    .then((value) => (Array.isArray(value) ? value.map(normalize).filter((m) => m !== "none") : []))
    .catch(() => [] as NativeMaterial[])
    .then((list) => {
      support = list;
      supportListeners.forEach((listener) => listener());
    });
}

/** The supported native materials, or null while the shell is still being asked. */
export function useNativeMaterialSupport(): readonly NativeMaterial[] | null {
  return useSyncExternalStore(
    (listener) => { supportListeners.add(listener); return () => { supportListeners.delete(listener); }; },
    () => support,
    () => null,
  );
}

/** Default preference when nothing valid is stored: Mica (vibrancy on macOS) where available, otherwise Solid. */
export function defaultMaterialChoice(list: readonly NativeMaterial[] | null): MaterialChoice {
  // Unknown yet: assume the translucent default so the preference does not flip on Win11/macOS; the native
  // call is held until the list arrives, so nothing is applied on an unsupported platform.
  if (list === null) return "mica";
  return list.includes("mica") || list.includes("vibrancy") ? "mica" : "solid";
}

/** Maps the preference to the material the shell should apply on this platform ("none" if unsupported). */
export function nativeMaterialFor(choice: MaterialChoice, list: readonly NativeMaterial[]): NativeMaterial {
  if (choice === "solid") return "none";
  if (list.includes("vibrancy")) return "vibrancy";
  return list.includes(choice) ? choice : "none";
}

/** `<html data-native-material>` is set only for an applied effect; CSS makes the shell translucent only under it. */
function applyAttribute(material: NativeMaterial) {
  const root = document.documentElement;
  if (material === "none") delete root.dataset.nativeMaterial;
  else root.dataset.nativeMaterial = material;
}

/** What the shell applied, and whether the main window is the foreground window. */
let current: NativeMaterial = "none";
let windowActive = true;
const SOLID_QUERIES = ["(prefers-reduced-transparency: reduce)", "(forced-colors: active)"];

/**
 * Windows draws Acrylic only for the active window, and not at all with transparency effects off. The webview stays
 * transparent either way, so translucent CSS would then show other apps through, unblurred: drop to solid instead.
 */
function render() {
  const solid = current === "acrylic" && (!windowActive || SOLID_QUERIES.some((query) => window.matchMedia?.(query).matches));
  applyAttribute(solid ? "none" : current);
}

function readWindowActive(): Promise<boolean> {
  return invoke<unknown>("native_material_window_active").then((value) => value !== false, () => true);
}

/**
 * Follows window activation. A focus or blur event is only a hint (dragging the title bar or moving focus inside the
 * webview emits them too), so each one asks the shell, after it settles, whether Floq is really in the foreground.
 */
function watchWindowActive(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  const check = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const request = ++latest;
      void readWindowActive().then((active) => {
        if (request !== latest) return;
        windowActive = active;
        render();
      });
    }, 100);
  };
  window.addEventListener("focus", check);
  window.addEventListener("blur", check);
  const unlisten = getCurrentWindow().onFocusChanged(check).catch(() => undefined);
  const queries = window.matchMedia ? SOLID_QUERIES.map((query) => window.matchMedia(query)) : [];
  queries.forEach((query) => query.addEventListener("change", render));
  return () => {
    clearTimeout(timer);
    latest++;
    window.removeEventListener("focus", check);
    window.removeEventListener("blur", check);
    queries.forEach((query) => query.removeEventListener("change", render));
    void unlisten.then((stop) => stop?.());
  };
}

/** Bumped on every set_native_material request; stale results are dropped. */
let generation = 0;

/**
 * Keeps the native window material in sync with the Material preference and the app theme.
 * No-op outside Tauri, so the browser build always stays solid.
 */
export function useNativeMaterial(choice: MaterialChoice) {
  const { theme = "system", resolvedTheme } = useTheme();
  const list = useNativeMaterialSupport();

  useEffect(() => (isTauri() ? watchWindowActive() : undefined), []);

  useEffect(() => {
    if (!isTauri() || list === null) return;
    const material = nativeMaterialFor(choice, list);
    // Before the theme resolves, follow the OS; next-themes reports it on the next render.
    const forcedTheme = theme === "system" || !resolvedTheme ? null : resolvedTheme;
    const request = ++generation;
    void invoke<unknown>("set_native_material", { material, theme: forcedTheme })
      .then(normalize, () => "none" as const)
      .then(async (applied) => {
        // Checked before painting, so a window that starts in the background never turns translucent.
        const active = applied === "acrylic" ? await readWindowActive() : true;
        // Only the latest request wins, so a slow earlier call cannot undo a newer setting.
        if (request !== generation) return;
        current = applied;
        windowActive = active;
        render();
      });
  }, [choice, list, theme, resolvedTheme]);
}

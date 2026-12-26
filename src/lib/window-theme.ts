import { useEffect } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useTheme } from "next-themes";

/** Keeps the desktop window (its own colour, file pickers, system dialogs) on the theme of the app. */
export function useWindowTheme() {
  const { theme = "system" } = useTheme();
  useEffect(() => {
    if (isTauri()) void invoke("set_window_theme", { theme: theme === "system" ? null : theme }).catch(() => undefined);
  }, [theme]);
}

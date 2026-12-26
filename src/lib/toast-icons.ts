import React from "react";
import {
  IconCircleCheck,
  IconInfoCircle,
  IconAlertTriangle,
  IconAlertOctagon,
  IconLoader,
  IconX,
} from "../components/icons.ts";
import type { ToasterProps } from "sonner";

export type SonnerToastType =
  | "success"
  | "info"
  | "warning"
  | "error"
  | "loading"
  | "default"
  | "message";

export const SONNER_TOAST_TYPES: readonly SonnerToastType[] = [
  "success",
  "info",
  "warning",
  "error",
  "loading",
  "default",
  "message",
] as const;

export type ToastIconsMap = NonNullable<ToasterProps["icons"]> & {
  default: React.ReactNode;
  message: React.ReactNode;
};

export const sonnerIcons: ToastIconsMap = {
  success: React.createElement(IconCircleCheck, { className: "size-4", "aria-hidden": "true" }),
  info: React.createElement(IconInfoCircle, { className: "size-4", "aria-hidden": "true" }),
  warning: React.createElement(IconAlertTriangle, { className: "size-4", "aria-hidden": "true" }),
  error: React.createElement(IconAlertOctagon, { className: "size-4", "aria-hidden": "true" }),
  loading: React.createElement(IconLoader, { className: "size-4 animate-spin", "aria-hidden": "true" }),
  close: React.createElement(IconX, { className: "size-3.5", "aria-hidden": "true" }),
  default: React.createElement(IconInfoCircle, { className: "size-4", "aria-hidden": "true" }),
  message: React.createElement(IconInfoCircle, { className: "size-4", "aria-hidden": "true" }),
};

export const toastIcons = sonnerIcons;

/** Returns the icon node for a toast type, falling back to the default icon. */
export function getToastIcon(type?: string | null): React.ReactNode {
  if (!type || !(type in sonnerIcons)) {
    return sonnerIcons.default;
  }
  return sonnerIcons[type as keyof ToastIconsMap];
}

/** Resolves an icon for a toast, using a custom icon if given, otherwise the icon for the type. */
export function resolveToastIcon(type?: string | null, customIcon?: React.ReactNode): React.ReactNode {
  if (customIcon !== undefined && customIcon !== null) {
    return customIcon;
  }
  return getToastIcon(type);
}

export const DEFAULT_TOAST_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="size-4" aria-hidden="true"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0"/><path d="M12 9h.01"/><path d="M11 12h1v4h1"/></svg>';

export interface ToastDomElement {
  matches?(selector: string): boolean;
  querySelector(selector: string): unknown;
  insertBefore?(newNode: unknown, referenceNode: unknown): unknown;
  prepend?(...nodes: unknown[]): void;
}

/**
 * Ensures a mounted toast element has an icon container so that the grid icon column
 * is never left as blank space.
 */
export function ensureToastIcon(el: HTMLElement | ToastDomElement, defaultSvg = DEFAULT_TOAST_ICON_SVG): boolean {
  if (typeof el.matches === "function" && !el.matches("[data-sonner-toast]")) {
    return false;
  }
  if (!el.querySelector(".cn-toast-icon, [data-icon]")) {
    if (typeof document !== "undefined") {
      const iconDiv = document.createElement("div");
      iconDiv.setAttribute("data-icon", "");
      iconDiv.className = "cn-toast-icon";
      iconDiv.setAttribute("aria-hidden", "true");
      iconDiv.innerHTML = defaultSvg;
      const content = el.querySelector(".cn-toast-content, [data-content]");
      if (content && typeof el.insertBefore === "function") {
        (el as { insertBefore(n: unknown, r: unknown): unknown }).insertBefore(iconDiv, content);
      } else if (typeof el.prepend === "function") {
        el.prepend(iconDiv);
      }
      return true;
    }
  }
  return false;
}

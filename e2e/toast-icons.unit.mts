// Run: node --experimental-strip-types --test e2e/toast-icons.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {
  sonnerIcons,
  toastIcons,
  getToastIcon,
  resolveToastIcon,
  DEFAULT_TOAST_ICON_SVG,
  ensureToastIcon,
  SONNER_TOAST_TYPES,
  type SonnerToastType,
} from "../src/lib/toast-icons.ts";

test("sonnerIcons and toastIcons cover all expected toast types", () => {
  const expectedTypes: readonly (SonnerToastType | "close")[] = [
    "success",
    "info",
    "warning",
    "error",
    "loading",
    "close",
    "default",
    "message",
  ];

  for (const type of expectedTypes) {
    assert.ok(type in sonnerIcons, `sonnerIcons must define an icon for "${type}"`);
    assert.ok(React.isValidElement(sonnerIcons[type as keyof typeof sonnerIcons]), `sonnerIcons["${type}"] must be a valid React element`);
  }

  assert.equal(sonnerIcons, toastIcons, "toastIcons is an alias for sonnerIcons");
});

test("SONNER_TOAST_TYPES list contains every sonner toast category including plain default and message", () => {
  assert.deepEqual(SONNER_TOAST_TYPES, [
    "success",
    "info",
    "warning",
    "error",
    "loading",
    "default",
    "message",
  ]);
});

test("getToastIcon returns corresponding icon for known types and falls back to default icon", () => {
  assert.equal(getToastIcon("success"), sonnerIcons.success);
  assert.equal(getToastIcon("info"), sonnerIcons.info);
  assert.equal(getToastIcon("warning"), sonnerIcons.warning);
  assert.equal(getToastIcon("error"), sonnerIcons.error);
  assert.equal(getToastIcon("loading"), sonnerIcons.loading);
  assert.equal(getToastIcon("default"), sonnerIcons.default);
  assert.equal(getToastIcon("message"), sonnerIcons.message);

  // Fallback to default icon for unknown or missing types
  assert.equal(getToastIcon(undefined), sonnerIcons.default);
  assert.equal(getToastIcon(null), sonnerIcons.default);
  assert.equal(getToastIcon(""), sonnerIcons.default);
  assert.equal(getToastIcon("unknown-type"), sonnerIcons.default);
});

test("resolveToastIcon prioritizes custom icons over default icons", () => {
  const custom = React.createElement("span", { "data-testid": "custom-icon" });

  assert.equal(resolveToastIcon("info", custom), custom);
  assert.equal(resolveToastIcon(undefined, custom), custom);
  assert.equal(resolveToastIcon("info", null), sonnerIcons.info);
  assert.equal(resolveToastIcon("info", undefined), sonnerIcons.info);
  assert.equal(resolveToastIcon(undefined, undefined), sonnerIcons.default);
});

test("DEFAULT_TOAST_ICON_SVG is an SVG string with size-4 class and accessibility attributes", () => {
  assert.ok(DEFAULT_TOAST_ICON_SVG.startsWith("<svg"));
  assert.ok(DEFAULT_TOAST_ICON_SVG.includes('class="size-4"'));
  assert.ok(DEFAULT_TOAST_ICON_SVG.includes('aria-hidden="true"'));
  assert.ok(DEFAULT_TOAST_ICON_SVG.endsWith("</svg>"));
});

test("ensureToastIcon ignores non-toast elements", () => {
  const nonToast = {
    matches(sel: string) {
      return sel !== "[data-sonner-toast]";
    },
    querySelector() {
      return null;
    },
  };
  assert.equal(ensureToastIcon(nonToast), false);
});

test("ensureToastIcon skips elements that already have an icon slot", () => {
  const toastWithIcon = {
    matches(sel: string) {
      return sel === "[data-sonner-toast]";
    },
    querySelector(sel: string) {
      if (sel.includes("cn-toast-icon")) return {};
      return null;
    },
  };
  assert.equal(ensureToastIcon(toastWithIcon), false);
});

test("ensureToastIcon inserts icon before content when content exists", () => {
  let inserted = false;
  let insertedNode: unknown = null;
  let referenceNode: unknown = null;

  const contentDummy = { name: "content" };

  const toastWithoutIcon = {
    matches(sel: string) {
      return sel === "[data-sonner-toast]";
    },
    querySelector(sel: string) {
      if (sel.includes(".cn-toast-content")) return contentDummy;
      return null;
    },
    insertBefore(newNode: unknown, refNode: unknown) {
      inserted = true;
      insertedNode = newNode;
      referenceNode = refNode;
    },
    prepend() {},
  };

  // In Node, document may not exist; provide mock if needed
  const hadDocument = typeof globalThis.document !== "undefined";
  if (!hadDocument) {
    (globalThis as unknown as { document: unknown }).document = {
      createElement(tag: string) {
        return {
          tagName: tag.toUpperCase(),
          className: "",
          innerHTML: "",
          setAttribute() {},
        };
      },
    };
  }

  try {
    const result = ensureToastIcon(toastWithoutIcon);
    assert.equal(result, true);
    assert.equal(inserted, true);
    assert.equal(referenceNode, contentDummy);
    assert.ok(insertedNode);
  } finally {
    if (!hadDocument) {
      delete (globalThis as unknown as { document?: unknown }).document;
    }
  }
});

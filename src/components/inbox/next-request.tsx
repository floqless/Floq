import { useEffect, useMemo } from "react";
import { IconArrowRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { selectInboxRow } from "@/lib/inbox-store";
import { useRuntime } from "@/lib/runtime/store";
import { nextWaiting } from "./chat-model";
import { inboxRows } from "./inbox-model";
import { useInbox } from "./use-inbox";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** Goes to the next request that waits, in any project. Not there when nothing else waits. */
export function NextRequest({ current }: { current: string | null }) {
  const { items } = useInbox();
  const { view, navigate } = useRuntime();
  const next = useMemo(() => nextWaiting(inboxRows(items, "needs-you"), current), [items, current]);
  const rowId = next?.rowId;
  useEffect(() => {
    if (!rowId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "j" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.defaultPrevented) return;
      // Terminals and open dialogs keep their keys.
      if (event.target instanceof Element && event.target.closest(".xterm, [role=dialog]")) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!rowId) return null;
  const open = () => { selectInboxRow(rowId); if (view !== "inbox") navigate("inbox"); };
  return (
    <Button type="button" variant="secondary" size="sm" className="mx-auto flex rounded-full" onClick={open} aria-label="Next request" aria-keyshortcuts={isMac ? "Meta+J" : "Control+J"}>
      Next<IconArrowRight aria-hidden="true" /><Kbd aria-hidden="true">{isMac ? "⌘J" : "Ctrl J"}</Kbd>
    </Button>
  );
}

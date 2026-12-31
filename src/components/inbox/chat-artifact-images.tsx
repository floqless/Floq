import { createContext, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useRuntime } from "@/lib/runtime/store";

export const ChatArtifactProject = createContext<string | null>(null);

export function useArtifactImages(box: RefObject<HTMLDivElement | null>, html: string, projectId: string | null) {
  const [slots, setSlots] = useState<{ html: string; nodes: HTMLElement[] } | null>(null);
  useLayoutEffect(() => {
    if (!projectId || !html.includes("data-artifact-image=")) {
      setSlots(null);
      return;
    }
    setSlots({ html, nodes: [...(box.current?.querySelectorAll<HTMLElement>("[data-artifact-image]") ?? [])] });
  }, [box, html, projectId]);
  if (!projectId || slots?.html !== html) return null;
  return slots.nodes.map((node, i) => createPortal(
    <ArtifactImage projectId={projectId} path={node.dataset.artifactImage!} label={node.textContent || ""} slot={node} />,
    node, projectId + i,
  ));
}

function ArtifactImage({ projectId, path, label, slot }: { projectId: string; path: string; label: string; slot: HTMLElement }) {
  const { client } = useRuntime();
  const [url, setUrl] = useState("");
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void client.artifactDownloadUrl({ projectId }, path).then(
        value => { if (!cancelled) setUrl(value); },
        () => { if (!cancelled) setFailed(true); },
      );
    }, { rootMargin: "320px" });
    observer.observe(slot);
    return () => { cancelled = true; observer.disconnect(); };
  }, [client, projectId, path, slot]);
  if (failed) return <span className="text-xs text-muted-foreground"> (Preview unavailable)</span>;
  if (!url) return null;
  return <>
    <button type="button" className="my-2 block max-w-full cursor-zoom-in overflow-hidden rounded-xl border bg-muted/40" onClick={() => setOpen(true)}>
      <img alt={label} src={url} className="max-h-80 max-w-full object-contain" onError={() => setFailed(true)} />
    </button>
    {open && <Dialog open onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-[min(92vw,1100px)]">
        <DialogTitle className="truncate pr-8 text-sm">{label}</DialogTitle>
        <img alt={label} src={url} className="max-h-[76vh] w-full rounded-md object-contain" />
      </DialogContent>
    </Dialog>}
  </>;
}

import { createContext, useMemo, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import FileDialog from "@/components/agents/right-sidebar/files-tab-file-dialog";
import { IconFiles } from "@/components/icons";
import { createPortal } from "react-dom";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useRuntime } from "@/lib/runtime/store";

export const ChatArtifactProject = createContext<string | null>(null);

export function useArtifactImages(box: RefObject<HTMLDivElement | null>, html: string, projectId: string | null) {
  const [slots, setSlots] = useState<{ html: string; nodes: HTMLElement[] } | null>(null);
  useLayoutEffect(() => {
    if (!projectId || !html.includes("data-artifact-")) {
      setSlots(null);
      return;
    }
    setSlots({ html, nodes: [...(box.current?.querySelectorAll<HTMLElement>("[data-artifact-image],[data-artifact-file]") ?? [])] });
  }, [box, html, projectId]);
  if (!projectId || slots?.html !== html) return null;
  return slots.nodes.map((node, i) => createPortal(
    node.dataset.artifactFile
      ? <ArtifactReference projectId={projectId} path={node.dataset.artifactFile} label={node.dataset.label || node.dataset.artifactFile} line={Number(node.dataset.line) || undefined} />
      : <ArtifactImage projectId={projectId} path={node.dataset.artifactImage!} label={node.textContent || ""} slot={node} />,
    node, projectId + i + (node.dataset.artifactFile || node.dataset.artifactImage),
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

function ArtifactReference({ projectId, path, label, line }: { projectId: string; path: string; label: string; line?: number }) {
  const { client } = useRuntime();
  const [open, setOpen] = useState(false);
  const target = useMemo(() => ({ projectId }), [projectId]);
  return <>
    <button type="button" className="chat-link inline text-left [overflow-wrap:anywhere] hover:underline focus-visible:outline-ring" title={path} disabled={!client} onClick={() => setOpen(true)}>
      <IconFiles aria-hidden className="mr-1 inline size-3.5 align-text-bottom" />{label}{line && <span className="ml-1 font-mono text-xs text-muted-foreground">L{line}</span>}
    </button>
    {open && client && <FileDialog client={client} target={target} path={path} source="artifacts" initialLine={line} onClose={() => setOpen(false)} />}
  </>;
}

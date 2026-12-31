import { useEffect, useMemo, useRef, useState } from "react";
import { IconChevronDown, IconPhoto, IconMovie, IconMusic, IconFileText, IconArchive, IconFiles, IconFile, IconClock, IconTypography, IconDatabase, IconArrowDown, IconArrowUp, IconCheck, IconChevronRight, IconDownload, IconEye, IconGrid4x4, IconInfoCircle, IconList, IconPackage, IconRefresh, IconSearch, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { PageTitle } from "@/components/window/page-title";
import { FileIcon, FolderIcon } from "@/components/agents/right-sidebar/file-icons";
import FileDialog from "@/components/agents/right-sidebar/files-tab-file-dialog";
import { useRuntime } from "@/lib/runtime/store";
import type { RuntimeClient } from "@/lib/runtime/client";
import type { ArtifactEntry } from "@/lib/runtime/workspace-files";
import { downloadWorkspacePath } from "@/lib/file-download";
import { cn } from "cn";

type Item = ArtifactEntry & { projectId: string; project: string; id: string };
const kinds = {
  Images: /\.(png|jpe?g|gif|webp|avif|bmp)$/i,
  Videos: /\.(mp4|mov|webm|m4v)$/i,
  Audio: /\.(mp3|wav|m4a|flac|ogg)$/i,
  Documents: /\.(pdf|docx?|pptx?|xlsx?|odt|csv|txt|md)$/i,
  Archives: /\.(zip|gz|tar|rar|7z)$/i,
};
const typeOptions = [
  ["All types", IconFiles, ""], ["Images", IconPhoto, "text-emerald-500"],
  ["Videos", IconMovie, "text-rose-500"], ["Audio", IconMusic, "text-violet-500"],
  ["Documents", IconFileText, "text-sky-500"], ["Archives", IconArchive, "text-amber-500"],
  ["Other", IconFile, "text-muted-foreground"],
] as const;
const sortOptions = [["Modified", IconClock], ["Name", IconTypography], ["Size", IconDatabase]] as const;
const kind = (name: string) => Object.entries(kinds).find(([, pattern]) => pattern.test(name))?.[0] ?? "Other";
const size = (n: number) => {
  const i = Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10));
  return (n / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " + ["B", "KB", "MB", "GB", "TB"][i];
};

function Thumbnail({ file, client }: { file: Item; client: RuntimeClient }) {
  const box = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState("");
  const video = kinds.Videos.test(file.name);
  useEffect(() => {
    if (!box.current || (!video && !kinds.Images.test(file.name))) return;
    let disposed = false;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      void client.artifactDownloadUrl({ projectId: file.projectId }, file.path)
        .then(link => { if (!disposed) setUrl(link); }).catch(() => {});
    }, { rootMargin: "160px" });
    observer.observe(box.current);
    return () => { disposed = true; observer.disconnect(); };
  }, [file.projectId, file.path, client, video]);
  return <span ref={box} className="grid aspect-[3/2] w-full place-items-center overflow-hidden rounded-lg bg-muted/75">
    {url ? video ? <video muted playsInline preload="metadata" src={url + "#t=0.1"} className="size-full object-contain" onError={() => setUrl("")} />
      : <img src={url} alt="" className="size-full object-contain" onError={() => setUrl("")} />
      : <FileIcon name={file.name} className="size-10" />}
  </span>;
}

export default function ArtifactsPage() {
  const { projects, client } = useRuntime();
  const projectKey = JSON.stringify(projects.map(p => ({ id: p.id, name: p.displayName?.trim() || p.name })));
  const folders = useMemo(() => (JSON.parse(projectKey) as { id: string; name: string }[]).sort((a,b) => a.name.localeCompare(b.name)), [projectKey]);
  const [files, setFiles] = useState<Item[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const [scope, setScope] = useState("");
  const [folder, setFolder] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All types");
  const [sort, setSort] = useState("Modified");
  const [desc, setDesc] = useState(true);
  const [list, setList] = useState(() => localStorage.getItem("floq:artifacts-layout") === "list");
  const [selected, select] = useState("");
  const [preview, setPreview] = useState<Item | null>(null);
  const [limit, setLimit] = useState(80);
  const current = folders.find(p => p.id === scope);

  useEffect(() => {
    setFiles([]); setIssues([]); setLoading(!!client); select(""); setPreview(null);
    if (!client) return;
    let disposed = false;
    const queue = [...folders];
    async function worker(api: RuntimeClient) {
      while (!disposed) {
        const project = queue.shift();
        if (!project) return;
        try {
          const listing = await api.listAllArtifacts(project.id);
          if (disposed) return;
          const items = listing.entries.map(entry => ({ ...entry, projectId: project.id, project: project.name, id: project.id + "/" + entry.path }));
          setFiles(prev => prev.concat(items));
          if (listing.truncated) setIssues(prev => [...prev, project.name + " (partial)"]);
        } catch {
          if (!disposed) setIssues(prev => [...prev, project.name]);
        }
      }
    }
    void Promise.all(Array.from({length: Math.min(4, folders.length)}, () => worker(client)))
      .then(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [client, folders, revision]);

  const counts = useMemo(() => {
    const map = new Map<string,number>();
    for (const file of files) map.set(file.projectId, (map.get(file.projectId) ?? 0) + 1);
    return map;
  }, [files]);
  const query = search.trim().toLowerCase();
  const scoped = useMemo(() => files.filter(f =>
    (!current || (f.projectId === current.id && f.path.startsWith(folder)))
    && (!query || (f.path + " " + f.project).toLowerCase().includes(query))
  ), [files, current, folder, query]);
  const typeCounts = useMemo(() => {
    const result = new Map<string, number>([["All types", scoped.length]]);
    for (const file of scoped) {
      const name = kind(file.name);
      result.set(name, (result.get(name) ?? 0) + 1);
    }
    return result;
  }, [scoped]);
  const matches = useMemo(() => scoped.filter(f => filter === "All types" || kind(f.name) === filter).sort((a,b) => (desc ? -1 : 1) * (sort === "Name" ? a.name.localeCompare(b.name,undefined,{ numeric:true })
    : sort === "Size" ? a.size - b.size : a.modifiedAt - b.modifiedAt) || a.id.localeCompare(b.id)),
  [scoped,filter,sort,desc]);
  const browsing = current && !query && filter === "All types";
  const subfolders = useMemo(() => {
    const children = new Map<string, number>();
    if (browsing) for (const file of matches) {
      const path = file.path.slice(folder.length);
      if (!path.includes("/")) continue;
      const name = path.split("/")[0];
      children.set(name, (children.get(name) ?? 0) + 1);
    }
    return [...children].sort(([a], [b]) => a.localeCompare(b));
  }, [browsing, matches, folder]);
  const visible = browsing ? matches.filter(f => !f.path.slice(folder.length).includes("/")) : matches;
  const active = visible.find(f => f.id === selected);
  function navigate(id: string, path = "") {
    setFolder(path);
    setScope(id); select(""); setSearch(""); setFilter("All types"); setLimit(80);
  }
  const mode = (asList: boolean) => {
    setList(asList); localStorage.setItem("floq:artifacts-layout", asList ? "list" : "grid");
  };
  const [, TypeIcon, tone] = typeOptions.find(([name]) => name === filter) ?? typeOptions[0];
  const directions = sort === "Name" ? ["A to Z", "Z to A"] : sort === "Size" ? ["Smallest first", "Largest first"] : ["Oldest first", "Newest first"];
  return <section className="flex h-full min-w-0 flex-col bg-background" aria-label="Artifacts">
    <PageTitle icon={<IconPackage />} title="Artifacts" detail={visible.length + " files"} />
    <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
      <div className="relative min-w-40 max-w-md flex-1">
        <IconSearch className="pointer-events-none absolute left-3 top-2 size-4 text-muted-foreground" />
        <Input type="search" aria-label="Search artifacts" placeholder="Search files, folders and projects" className="border-transparent bg-muted/70 pl-9 shadow-none dark:bg-muted/70" value={search} onChange={e => {setSearch(e.target.value);select("");setLimit(80);}} />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost" aria-label="File type" className="gap-2 data-[state=open]:bg-accent">
            <TypeIcon className={tone} />{filter}<IconChevronDown className="size-3 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={7} className="w-56 rounded-xl p-1.5">
          <DropdownMenuRadioGroup value={filter} onValueChange={value => { setFilter(value); select(""); setLimit(80); }}>
            {typeOptions.map(([name, Icon, color]) => <DropdownMenuRadioItem key={name} value={name} className="h-9 gap-2.5 px-2 pr-8 text-[13px]">
              <Icon className={color} />{name}
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">{typeCounts.get(name) ?? 0}</span>
            </DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="ml-auto flex items-center gap-0.5 border-r pr-2">
        <Button size="icon-sm" variant="ghost" className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground" aria-pressed={list} aria-label="List view" onClick={() => mode(true)}><IconList /></Button>
        <Button size="icon-sm" variant="ghost" className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground" aria-pressed={!list} aria-label="Grid view" onClick={() => mode(false)}><IconGrid4x4 /></Button>
      </div>
      <Button size="icon-sm" variant="ghost" aria-label="Refresh artifacts" disabled={loading} onClick={() => refresh(v => v + 1)}><IconRefresh className={loading ? "animate-spin" : ""} /></Button>
    </div>
    <div className="relative flex min-h-0 flex-1">
      <div className="min-w-0 flex-1 overflow-auto px-5 pb-6" aria-busy={loading}>
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-background py-3">
          <Button variant="ghost" className="-ml-2" onClick={() => navigate("")}>All projects</Button>
          {current && <><IconChevronRight className="size-4 text-muted-foreground" /><Button variant="ghost" className="max-w-60" onClick={() => navigate(current.id)}><span className="truncate">{current.name}</span></Button>
          {folder.split("/").filter(Boolean).map((part, index, parts) => <Button variant="ghost" key={index} className="max-w-48" onClick={() => navigate(current.id, parts.slice(0,index+1).join("/") + "/")}><IconChevronRight /><span className="truncate">{part}</span></Button>)}</>}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" aria-label="Sort by" className="ml-auto gap-1.5 text-muted-foreground data-[state=open]:bg-accent">
                {desc ? <IconArrowDown /> : <IconArrowUp />}{sort}<IconChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48 rounded-xl p-1.5">
              <DropdownMenuRadioGroup value={sort} onValueChange={v => {setSort(v); setDesc(v !== "Name");}}>
                {sortOptions.map(([name, Icon]) => <DropdownMenuRadioItem className="h-8 gap-2.5 text-[13px]" key={name} value={name}><Icon />{name}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuRadioGroup value={String(desc)} onValueChange={value => setDesc(value === "true")}>
                {directions.map((label, i) => <DropdownMenuRadioItem className="h-8 gap-2.5 text-[13px]" key={label} value={String(!!i)}>{i ? <IconArrowDown /> : <IconArrowUp />}{label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {!!issues.length && <p role="alert" className="mb-4 text-sm text-destructive">Could not load all files from {issues.join(", ")}. Refresh to retry.</p>}
        {!current && !query && filter === "All types" && <div className="mb-6 grid grid-cols-[repeat(auto-fill,minmax(min(100%,205px),1fr))] gap-3">
          {folders.map(p => <Button key={p.id} variant="ghost" className="h-11 justify-start gap-2.5 rounded-lg bg-muted/60 px-3 text-[13px]" title={p.name} onClick={() => navigate(p.id)}>
            <FolderIcon className="size-5" /><span className="truncate">{p.name}</span>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{counts.get(p.id) ?? (loading ? "..." : 0)}</span>
          </Button>)}
        </div>}
        {current && !!subfolders.length && <div className="mb-6 grid grid-cols-[repeat(auto-fill,minmax(min(100%,205px),1fr))] gap-3">
          {subfolders.map(([name, count]) => <Button key={name} variant="ghost" className="h-11 justify-start gap-2.5 rounded-lg bg-muted/60 px-3 text-[13px]" title={name} onClick={() => navigate(current.id, folder + name + "/")}>
            <FolderIcon className="size-5" /><span className="truncate">{name}</span><span className="ml-auto text-xs text-muted-foreground">{count}</span>
          </Button>)}
        </div>}
        <h2 className="mb-3 text-[13px] font-medium text-muted-foreground">{query ? "Search results" : "Files"} <span className="ml-1 text-xs text-muted-foreground">{visible.length}</span></h2>
        {!visible.length && !subfolders.length && <p role="status" className="py-14 text-center text-sm text-muted-foreground">{!client ? "Connect to the runtime to see artifacts." : loading ? "Loading artifacts..." : query || filter !== "All types" ? "No matching files." : "No artifacts yet."}</p>}
        <div className={list ? "divide-y" : "grid grid-cols-[repeat(auto-fill,minmax(min(100%,205px),1fr))] gap-3"}>
          {visible.slice(0,limit).map(f => <button type="button" key={f.id} aria-pressed={selected === f.id} title={f.project + " / " + f.path}
            className={cn("flex w-full min-w-0 cursor-pointer gap-1.5 rounded-xl text-left text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-field-focus",
              list ? "items-center px-3 py-3" : "flex-col p-1.5",
              selected === f.id ? "bg-accent text-accent-foreground" : "hover:bg-muted")}
            onClick={() => select(f.id)} onDoubleClick={() => setPreview(f)} onKeyDown={e => {if(e.key === "Enter") setPreview(f);}}>
            {!list && client && <Thumbnail client={client} file={f} />}
            <span className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-1 font-medium"><FileIcon name={f.name} className="size-4" /><span className="truncate">{f.name}</span>{selected === f.id && <IconCheck aria-hidden className="ml-auto size-4 shrink-0" />}</span>
            <span className={cn("flex min-w-0 items-center justify-between gap-2 px-1 text-xs text-muted-foreground", list ? "w-2/5" : "w-full")}>
              <span className="truncate">{f.project}</span><span className="shrink-0 tabular-nums">{size(f.size)}</span>
            </span>
            {list && <span className="hidden w-24 text-right text-xs text-muted-foreground lg:block">{new Date(f.modifiedAt).toLocaleDateString()}</span>}
          </button>)}
        </div>
        {limit < visible.length && <Button variant="secondary" className="mt-4" onClick={() => setLimit(n => n + 80)}>Show more files</Button>}
      </div>
      {active && client && <aside aria-label="File details" className="absolute inset-y-0 right-0 z-20 w-80 max-w-full overflow-auto border-l bg-background p-4 shadow-lg lg:static lg:shadow-none">
        <div className="mb-5 flex items-center gap-2"><IconInfoCircle className="size-4" /><h2 className="flex-1 text-sm font-medium">File details</h2>
          <Button variant="ghost" size="icon-sm" aria-label="Close details" onClick={() => select("")}><IconX /></Button></div>
        <Thumbnail key={active.id} file={active} client={client} />
        <h3 className="my-4 break-all text-sm font-semibold">{active.name}</h3>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setPreview(active)}><IconEye />Preview</Button>
          <Button size="sm" variant="ghost" onClick={() => void downloadWorkspacePath(client,{projectId:active.projectId},active.path,"file",active.name,"artifacts")}><IconDownload />Download</Button>
        </div>
        <dl className="mt-5 space-y-4 border-t pt-4 text-[13px]">
          {[["Project",active.project],["Location",active.path],["Type",kind(active.name)],["Size",size(active.size)],["Modified",new Date(active.modifiedAt).toLocaleString()]].map(([key,value]) =>
            <div key={key} className="grid grid-cols-[5rem_1fr] gap-3"><dt className="text-muted-foreground">{key}</dt><dd className="min-w-0 break-words">{value}</dd></div>)}
        </dl>
      </aside>}
    </div>
    {client && preview && <FileDialog key={preview.id} client={client} target={{projectId:preview.projectId}} path={preview.path} label={preview.project} source="artifacts" onClose={() => setPreview(null)} />}
  </section>;
}

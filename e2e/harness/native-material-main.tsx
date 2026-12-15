// Test harness: the app shell surfaces (real classes and dialog components) driven by the real useNativeMaterial
// hook. The spec mocks the Tauri bridge before this loads. ?dialog=settings|app|plain|terminal|sheet|popover|menu
import React from "react";
import ReactDOM from "react-dom/client";
import { ThemeProvider } from "next-themes";
import "@/index.css";
import "./font-shim";
import { useNativeMaterial } from "@/lib/native-material";
import { useMaterialPreference } from "@/lib/material-preference";
import { AppDialog } from "@/components/ui/app-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FloqSurface } from "@/components/ui/floq-surface";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

const which = new URLSearchParams(location.search).get("dialog");

function Overlay() {
  const title = <><DialogTitle>Title</DialogTitle><DialogDescription>Body text</DialogDescription></>;
  if (which === "settings") return (
    <Dialog open><DialogContent className="settings-dialog h-[500px] w-[700px] sm:max-w-[700px]">{title}</DialogContent></Dialog>
  );
  if (which === "plain") return <Dialog open><DialogContent>{title}</DialogContent></Dialog>;
  if (which === "app") return <AppDialog open onOpenChange={() => {}} title="Sign in" description="Body"><div className="h-40">content</div></AppDialog>;
  if (which === "terminal") return (
    <Dialog open>
      <DialogContent showCloseButton={false} className="terminal-dialog-shell flex h-[500px] w-[800px] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <FloqSurface className="terminal-dialog-toolbar flex h-12 items-center px-3">{title}</FloqSurface>
        <div className="terminal-dialog-body min-h-0 flex-1" />
      </DialogContent>
    </Dialog>
  );
  if (which === "sheet") return <Sheet open><SheetContent><SheetTitle>Title</SheetTitle><SheetDescription>Body</SheetDescription></SheetContent></Sheet>;
  if (which === "popover") return <Popover open><PopoverTrigger className="fixed top-60 left-96">p</PopoverTrigger><PopoverContent className="h-40">Popover</PopoverContent></Popover>;
  if (which === "menu") return <DropdownMenu open><DropdownMenuTrigger className="fixed top-60 left-96">m</DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem>One</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
  return null;
}

function App() {
  const [material] = useMaterialPreference();
  useNativeMaterial(material);
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <header className="floq-titlebar" style={{ height: 40 }} />
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <div data-slot="sidebar-inner" style={{ width: 220 }}>Sidebar</div>
        <main className="workspace-surface" data-workspace-view="canvas" style={{ flex: 1 }}><div className="canvas-chrome" style={{ height: "100%" }} /></main>
        <aside className="floq-right-sidebar" style={{ width: 260 }}>Artifacts</aside>
      </div>
      <footer className="floq-footer" style={{ height: 28 }} />
      <Overlay />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <ThemeProvider attribute={["class", "data-theme"]} defaultTheme="dark" enableSystem><App /></ThemeProvider>,
);

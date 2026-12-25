import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { IconPlus } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRuntime } from "@/lib/runtime/store";
import HomeNow from "./home-now";
import type { UsageFilters } from "./home-usage";
import { LoadingDashboard } from "./usage-loading";
import "./home.css";

/** Shown when the tab's code cannot be loaded (an update replaced the files): Now must keep working. */
function UsageUnavailable() {
  return <div role="alert" className="home-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4">
    <p className="text-sm text-muted-foreground">Could not open Usage. Reload Floq to try again.</p>
    <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload</Button>
  </div>;
}
// The charts are the heaviest code on this page. They are loaded the first time Usage opens.
const HomeUsage = lazy(() => import("./home-usage").catch(() => ({ default: UsageUnavailable as typeof import("./home-usage").default })));

export default function HomeView() {
  const { setNewAgentOpen } = useRuntime();
  const [tab, setTab] = useState("now");
  const [filters, setFilters] = useState<UsageFilters>({ range: "7d", projectId: null, metric: "tokens" });
  // The button in Usage that leads here goes away with its tab: keyboard focus moves on to what it opened.
  const toNeeds = useRef(false);
  useEffect(() => {
    if (tab !== "now" || !toNeeds.current) return;
    toNeeds.current = false;
    document.getElementById("home-needs-you")?.focus();
  }, [tab]);

  return <div className="home-root absolute inset-0 overflow-y-auto">
    <div aria-hidden="true" className="home-backdrop" />
    <div className="home-page @container relative mx-auto flex min-h-full w-full max-w-[1040px] flex-col px-6 pt-[clamp(28px,6vh,64px)] pb-12 sm:px-10">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-heading font-semibold tracking-tight">Home</h1>
        <Button onClick={() => setNewAgentOpen(true)}><IconPlus aria-hidden="true" />New agent</Button>
      </div>
      {/* A closed tab is unmounted, so Usage does no work and holds no charts while Now is open. */}
      <Tabs value={tab} onValueChange={setTab} className="gap-7">
        <TabsList variant="line" aria-label="Home">
          <TabsTrigger value="now" className="px-3">Now</TabsTrigger>
          <TabsTrigger value="usage" className="px-3">Usage</TabsTrigger>
        </TabsList>
        <TabsContent value="now"><HomeNow /></TabsContent>
        <TabsContent value="usage"><Suspense fallback={<LoadingDashboard />}><HomeUsage filters={filters} onFilters={setFilters} onOpenNow={() => { toNeeds.current = true; setTab("now"); }} /></Suspense></TabsContent>
      </Tabs>
    </div>
  </div>;
}

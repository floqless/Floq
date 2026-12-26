import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { IconPlus } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageTitle } from "@/components/window/page-title";
import { useRuntime } from "@/lib/runtime/store";
import HomeNow from "./home-now";
import type { UsageFilters } from "./home-usage";
import { LoadingDashboard } from "./usage-loading";
import "./home.css";

/** Shown when the tab's code cannot be loaded (an update replaced the files): Now must keep working. */
function UsageUnavailable() {
  return <div role="alert" className="home-card flex flex-wrap items-center justify-between gap-3 rounded-xl border px-5 py-4">
    <p className="text-sm text-muted-foreground">Could not open Usage. Reload Floq to try again.</p>
    <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>Reload</Button>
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
    // One frame later: the tab's content is mounted after the tab itself has changed.
    const frame = requestAnimationFrame(() => document.getElementById("home-needs-you")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [tab]);

  return <div className="home-root absolute inset-0 overflow-y-auto">
    {/* A closed tab is unmounted, so Usage does no work and holds no charts while Now is open. */}
    <Tabs value={tab} onValueChange={setTab} className="home-page @container mx-auto min-h-full w-full max-w-[1320px] gap-0 p-5 pb-10">
        <PageTitle title="Home">
          <TabsList aria-label="Home" className="h-7">
            <TabsTrigger value="now" className="px-3 text-xs">Now</TabsTrigger>
            <TabsTrigger value="usage" className="px-3 text-xs">Usage</TabsTrigger>
          </TabsList>
          <Button size="sm" onClick={() => setNewAgentOpen(true)}><IconPlus aria-hidden="true" />New agent</Button>
        </PageTitle>
        <TabsContent value="now"><HomeNow /></TabsContent>
        <TabsContent value="usage"><Suspense fallback={<LoadingDashboard />}><HomeUsage filters={filters} onFilters={setFilters} onOpenNow={() => { toNeeds.current = true; setTab("now"); }} /></Suspense></TabsContent>
    </Tabs>
  </div>;
}

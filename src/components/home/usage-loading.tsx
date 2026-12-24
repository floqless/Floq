import { Skeleton } from "@/components/ui/skeleton";

export function LoadingDashboard() {
  return <div className="grid gap-10" aria-label="Loading operations dashboard" aria-busy="true">
    <div className="flex items-center justify-between"><Skeleton className="h-8 w-40" /><Skeleton className="h-8 w-44" /></div>
    <div className="grid grid-cols-2 gap-2 @[700px]:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>
    <div className="grid gap-8 @[860px]:grid-cols-[1.7fr_1fr]"><Skeleton className="h-80 rounded-2xl" /><Skeleton className="h-80 rounded-2xl" /></div>
    <div className="grid gap-8 @[860px]:grid-cols-[1.7fr_1fr]"><Skeleton className="h-72 rounded-2xl" /><Skeleton className="h-72 rounded-2xl" /></div>
  </div>;
}

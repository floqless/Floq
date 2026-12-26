import { useEffect, useState } from "react";

const valid = (d: Date) => !Number.isNaN(d.getTime());
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysAgo = (d: Date, now: Date) => Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
const yearOf = (d: Date, now: Date) => (d.getFullYear() === now.getFullYear() ? undefined : "numeric" as const);

export const clockTime = (value: string | number): string => {
  const d = new Date(value);
  return valid(d) ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
};

export const fullDate = (iso: string): string => {
  const d = new Date(iso);
  return valid(d) ? d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }) : "";
};

/** Time of a list row: "now", "5 min", the clock today, "Yesterday", a weekday, then a short date. */
export function rowTime(iso: string, now: Date): string {
  const d = new Date(iso);
  if (!valid(d)) return "";
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min`;
  const days = daysAgo(d, now);
  if (days <= 0) return clockTime(iso);
  if (days === 1) return "Yesterday";
  return days < 7 ? d.toLocaleDateString(undefined, { weekday: "short" }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: yearOf(d, now) });
}

/** Text of a day separator. */
export function dayLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  if (!valid(d)) return "";
  const days = daysAgo(d, now);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: yearOf(d, now) });
}

/** The current time, renewed every minute. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

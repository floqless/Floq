import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { IconChevronRight } from "@/components/icons";
import { cn } from "cn";

/** Name of a sidebar section, which opens and closes it. The chevron shows under the pointer, with focus, or while the section is closed; then the number of hidden rows shows too. */
export const SectionToggle = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { open: boolean; label: string; count?: number }>(
  function SectionToggle({ open, label, count, className, ...props }, ref) {
    return (
      <button ref={ref} type="button" aria-expanded={open} className={cn("sidebar-section-toggle", className)} {...props}>
        <span>{label}</span>
        {!open && !!count && <span aria-hidden="true" className="sidebar-section-count">{count}</span>}
        <IconChevronRight aria-hidden stroke={1.75} className="sidebar-section-chevron" />
      </button>
    );
  },
);

/** Opens and closes with its height. Closed content stays mounted but cannot be reached. */
export function SectionBody({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return <div id={id} className="sidebar-section-body" data-open={open} inert={!open} aria-hidden={!open}><div>{children}</div></div>;
}

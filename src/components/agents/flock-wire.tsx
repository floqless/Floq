import type { ReactNode } from "react";
import { cn } from "cn";
import { robotAvatarSvg } from "@/lib/robot-avatar";

/** Room for this many birds before the wire looks crowded; fewer birds still sit at the left, as if more could land. */
const MIN_PERCHES = 8;

/** How far the wire hangs at `t` (0 to 1), in px: the same quadratic curve the SVG draws. */
const sagAt = (t: number, sag: number) => 2 * t * (1 - t) * sag;

/** A slack wire with agents perched on it: Floq's signature. Decorative (hidden from screen readers) unless it has a `label`. */
export function FlockWire({ birds, size, sag, label, className }: { birds: { key: string; node: ReactNode }[]; size: number; /** Control point depth in px; the wire hangs half of it. */ sag: number; label?: string; className?: string }) {
    const slots = Math.max(birds.length, MIN_PERCHES);
    const top = size + 8;
    // The marks leave a margin under the body: come down by that much, so the bird sits on the wire and not above it.
    const perch = Math.round(size * 0.14);
    return (
        <div className={cn("flock-wire", className)} style={{ height: top + sag / 2 + 10 }}>
            <svg aria-hidden="true" viewBox={`0 0 100 ${sag}`} preserveAspectRatio="none" className="flock-wire-line" style={{ top, height: sag }}>
                <path d={`M0,0 Q50,${sag} 100,0`} vectorEffect="non-scaling-stroke" />
            </svg>
            <ul aria-label={label} aria-hidden={label ? undefined : true}>
                {birds.map((bird, i) => {
                    const t = (i + 0.5) / slots;
                    return <li key={bird.key} style={{ left: `${t * 100}%`, top: top + sagAt(t, sag) - size + perch, width: size, height: size }}>{bird.node}</li>;
                })}
            </ul>
        </div>
    );
}

/** A bird that stands for no agent (sign-in). */
export function DecorativeBird({ seed }: { seed: string }) {
    return <span className="block size-full" dangerouslySetInnerHTML={{ __html: robotAvatarSvg(seed, true) }} />;
}

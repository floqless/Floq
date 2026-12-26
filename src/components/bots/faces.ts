import { AVATAR_PALETTE, avatarSpec } from "@/lib/robot-avatar";

type Spec = ReturnType<typeof avatarSpec>;
function find(start: () => string, wanted: (spec: Spec) => boolean, tries: number): string | null {
    for (let i = 0; i < tries; i++) {
        const seed = start();
        if (wanted(avatarSpec(seed))) return seed;
    }
    return null;
}
const random = () => crypto.randomUUID();

/** Another face: a new shape and a new colour, so every press is a visible change. */
export function nextFace(current: string): string {
    const now = avatarSpec(current);
    return find(random, (s) => s.shape !== now.shape && s.color !== now.color, 60) ?? random();
}

/** The same face in the next colour of the palette. */
export function nextColour(current: string): string {
    const now = avatarSpec(current);
    const colour = AVATAR_PALETTE[(AVATAR_PALETTE.findIndex((c) => c === now.color) + 1) % AVATAR_PALETTE.length];
    const same = (s: Spec) => s.color === colour && s.shape === now.shape;
    return find(random, (s) => same(s) && s.eyes === now.eyes, 4000) ?? find(random, same, 1000) ?? random();
}

const TEMPLATE_FACES: Record<string, [shape: string, colour: string]> = {
    assistant: ["orb", "#FF8A08"], builder: ["tile", "#1E96E8"], reviewer: ["wave", "#9B5DE5"],
    researcher: ["cloud", "#0FA69A"], planner: ["clover", "#4F6BED"], tester: ["bean", "#E8457C"],
};
const faces = new Map<string, string>();
/** Every template has its own face, always the same one. */
export function templateFace(id: string): string {
    const known = faces.get(id);
    if (known) return known;
    const [shape, colour] = TEMPLATE_FACES[id] ?? [];
    let n = 0;
    const seed = (shape && find(() => `${id}-${n++}`, (s) => s.shape === shape && s.color === colour && s.eyes !== "sleepy", 5000)) || id;
    faces.set(id, seed);
    return seed;
}

export const faceColour = (seed: string): string => avatarSpec(seed).color;

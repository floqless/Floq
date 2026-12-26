import { IconArrowsShuffle, IconPalette } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { robotAvatarSvg } from "@/lib/robot-avatar";
import { nextColour, nextFace } from "./faces";
import "./bots.css";

/** The face as it is, without the provider badge or the avatar setting: for the places where the user chooses or meets it. */
export function BotFace({ seed, className }: { seed: string; className?: string }) {
    return <span key={seed} aria-hidden="true" className={`bot-face block ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: robotAvatarSvg(seed, true) }} />;
}

/** The large face of a bot being made or edited, with a button for another face and one for another colour. */
export function AvatarChooser({ seed, disabled, onChange }: { seed: string; disabled?: boolean; onChange: (seed: string) => void }) {
    return (
        <div className="flex flex-col items-center gap-3">
            <div className="bot-stage"><BotFace seed={seed} className="size-34" /></div>
            <div className="flex gap-2">
                <Button type="button" variant="secondary" aria-label="Shuffle the face" disabled={disabled} onClick={() => onChange(nextFace(seed))}><IconArrowsShuffle aria-hidden="true" />Shuffle</Button>
                <Button type="button" variant="secondary" aria-label="Change the colour" disabled={disabled} onClick={() => onChange(nextColour(seed))}><IconPalette aria-hidden="true" />Colour</Button>
            </div>
        </div>
    );
}

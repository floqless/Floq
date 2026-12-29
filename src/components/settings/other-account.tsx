import { IconAlertTriangle } from "@/components/icons";
import { Button } from "@/components/ui/button";

/** Shown while another account is added: the browser usually signs in with the first one again. */
export function OtherAccountHint({ account }: { account: string }) {
    return (
        <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            Your browser may still be signed in to the first {account}. Switch accounts there, or copy the link into a private window.
        </p>
    );
}

/** The sign-in worked, but with an account that was linked already. */
export function SameAccount({ label, account, onRetry }: { label: string; account: string; onRetry: () => void }) {
    return (
        <div role="alert" className="flex flex-col gap-3">
            <div className="flex gap-2.5 text-sm">
                <IconAlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-500" />
                <div className="space-y-1">
                    <p className="font-medium">You signed in to the same account again: {label}</p>
                    <p className="text-xs leading-relaxed text-muted-foreground">Its login was renewed, and no account was added. To add another one, switch the {account} in your browser first, or open the link in a private window.</p>
                </div>
            </div>
            <div><Button onClick={onRetry}>Try again</Button></div>
        </div>
    );
}

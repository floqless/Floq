import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { IconCheck, IconClipboard, IconCopy, IconExternalLink } from "@/components/icons";
import { toast } from "sonner";
import { AppDialog, ErrorBanner, FlowStep } from "@/components/ui/app-dialog";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { canReadClipboard, copyText, pasteShortcut, readClipboardText } from "@/lib/clipboard";
import { openExternal } from "@/lib/open-external";
import { RuntimeError } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import { OtherAccountHint, SameAccount } from "./other-account";
import { confirmProviderStatus } from "./use-provider-status";
import type { ClaudeOAuthStart } from "@/lib/runtime/types";

interface Props {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConnected?: () => void;
    /** Connect this login as an extra Claude account (the active one stays as it is). */
    addAccount?: boolean;
    /** Signing in again to this linked account. */
    relogin?: string;
    /** The runtime has no oauth/start endpoint: use the terminal flow instead. */
    onUnsupported: () => void;
}

/** The code is "<code>#<state>": strip whitespace and surrounding quotes but keep the '#'. */
const cleanCode = (raw: string) =>
    [...raw]
        .filter((c) => c.trim() !== "")
        .join("")
        .replace(/^["']+|["']+$/g, "");

const isMissing = (e: unknown) => e instanceof RuntimeError && (e.status === 404 || e.status === 405) && e.code !== "flow_expired";
const isExpired = (e: unknown) =>
    e instanceof RuntimeError && (e.status === 410 || /expired|flow_not_found|unknown_flow/i.test(e.code + " " + e.message));

export default function ClaudeOAuthDialog({ open: isOpen, onOpenChange, onConnected, onUnsupported, addAccount, relogin }: Props) {
    const { client } = useRuntime();
    const [flow, setFlow] = useState<ClaudeOAuthStart | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [opened, setOpened] = useState(false);
    const [copied, setCopied] = useState(false);
    const [code, setCode] = useState("");
    const [codeError, setCodeError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const [plan, setPlan] = useState<string | null | undefined>(undefined);
    const [connected, setConnected] = useState(false);
    const [same, setSame] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [cooldown, setCooldown] = useState(0);
    const startRef = useRef<{ key: number; promise: Promise<ClaudeOAuthStart> } | null>(null);
    const input = useRef<HTMLInputElement>(null);

    // Rate-limit countdown (seconds) shown on the Submit button.
    useEffect(() => {
        if (cooldown <= 0) return;
        const timer = setTimeout(() => setCooldown((n) => n - 1), 1000);
        return () => clearTimeout(timer);
    }, [cooldown]);

    // Start one flow per open/attempt (StrictMode's remount reuses the in-flight request).
    useEffect(() => {
        if (!isOpen || !client) return;
        let cancelled = false;
        setFlow(null);
        setError(null);
        setSame(null);
        if (startRef.current?.key !== attempt) startRef.current = { key: attempt, promise: client.claudeOAuthStart() };
        const started = startRef.current;
        started.promise
            .then((f) => {
                if (!cancelled) setFlow(f);
            })
            .catch((e) => {
                if (startRef.current === started) startRef.current = null;
                if (cancelled) return;
                if (isMissing(e)) onUnsupported();
                else setError(errorMessage(e));
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen, client, attempt, onUnsupported]);

    function close(next: boolean) {
        if (next) return onOpenChange(true);
        startRef.current = null;
        onOpenChange(false);
    }

    async function copyLink() {
        if (!flow) return;
        try {
            await copyText(flow.authorizeUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            toast.error("Could not copy the link", { description: "Use the button to open it in your browser instead." });
        }
    }

    async function pasteFromClipboard() {
        if (!canReadClipboard()) {
            input.current?.focus();
            toast.info("Paste the code", { description: "Press " + pasteShortcut() + " to paste it into the field." });
            return;
        }
        try {
            setCode((await readClipboardText()) ?? "");
            setCodeError(null);
        } catch {
            toast.error("Could not read the clipboard", { description: "Paste with " + pasteShortcut() + " instead." });
        }
    }

    async function submit(raw: string = code) {
        const clean = cleanCode(raw);
        if (!client || !flow || !clean || sending || cooldown > 0) return;
        setSending(true);
        setCodeError(null);
        setNotice(null);
        try {
            const result = await client.claudeOAuthFinish(flow.flowId, clean, addAccount ? { addAccount: true } : undefined);
            if (!result.connected) throw new Error("Claude did not connect. Try again.");
            setPlan(result.plan);
            const reserve = result.active === false || (result.active === undefined && addAccount);
            if (reserve && relogin === undefined && result.renewed) {
                setSame(result.label ?? "an account that is already here");
                setCode("");
                setOpened(false);
                onConnected?.();
                return;
            }
            setConnected(true);
            if (!reserve) confirmProviderStatus(client, "claude", result);
            if (!reserve && result.active) toast.success("Claude connected");
            else if (relogin !== undefined && addAccount && result.renewed === false) toast.info("That was another account", { description: `${result.label ?? "It"} was added. ${relogin} still needs its sign-in.` });
            else if (relogin !== undefined) toast.success(`${relogin} is signed in again`);
            else toast.success(reserve ? "Claude account added" : "Claude connected", { description: reserve ? "It stays in reserve until a usage limit moves your agents to it." : "Claude sessions can now use your account." });
            onConnected?.();
            setTimeout(() => close(false), 1000);
        } catch (e) {
            if (isExpired(e)) {
                // The flow timed out on the server: start a fresh one automatically.
                setNotice("Sign-in link refreshed. Open it again.");
                setOpened(false);
                setCode("");
                setAttempt((n) => n + 1);
            } else if (e instanceof RuntimeError && (e.status === 429 || e.code === "rate_limited")) {
                setCodeError(e.message);
                setCooldown(30);
            } else if (e instanceof RuntimeError && e.status === 502) {
                setCodeError("Couldn't reach Anthropic, try again.");
            } else if (e instanceof RuntimeError && (e.code === "invalid_code" || e.status === 400)) {
                setCodeError("That code wasn't accepted. Copy the whole code from the sign-in page and try again.");
            } else {
                setCodeError(errorMessage(e));
            }
        } finally {
            setSending(false);
        }
    }

    function onPasteCode(event: ClipboardEvent<HTMLInputElement>) {
        const clean = cleanCode(event.clipboardData.getData("text"));
        if (clean.length >= 10) {
            event.preventDefault();
            setCode(clean);
            void submit(clean);
        }
    }

    return (
        <AppDialog
            open={isOpen}
            onOpenChange={close}
            size="md"
            icon={<IconBrandClaude />}
            title={relogin !== undefined ? "Sign in again" : addAccount ? "Add Claude account" : "Connect Claude"}
            description={relogin !== undefined ? `Use ${relogin}.` : addAccount ? "Sign in with the other Claude account." : "Sign in with your Claude subscription. No API key needed."}
            footer={
                <Button variant="secondary" onClick={() => close(false)}>
                    {connected || same !== null ? "Close" : "Cancel"}
                </Button>
            }
        >
            {error ? (
                <div className="flex flex-col gap-3">
                    <ErrorBanner>{error}</ErrorBanner>
                    <div>
                        <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
                    </div>
                </div>
            ) : same !== null ? (
                <SameAccount label={same} account="Claude account" onRetry={() => setAttempt((n) => n + 1)} />
            ) : connected ? (
                <p className="flex items-center gap-2 text-sm">
                    <IconCheck className="size-4 text-emerald-500" />
                    Connected{plan ? " · " + plan : ""}
                </p>
            ) : (
                <div className="flex flex-col gap-3">
                    {addAccount && <OtherAccountHint account="Claude account" />}
                    {notice && <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{notice}</p>}
                    <FlowStep index={1} state={opened ? "done" : "active"} title="Open the sign-in page" hint="Sign in with your Claude account and approve access.">
                        {flow ? (
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    onClick={() => {
                                        setOpened(true);
                                        void openExternal(flow.authorizeUrl).catch((e) => toast.error("Could not open the browser", { description: errorMessage(e) }));
                                        setTimeout(() => input.current?.focus(), 100);
                                    }}
                                >
                                    <IconExternalLink />
                                    Open sign-in page
                                </Button>
                                <Button variant="secondary" size="icon" aria-label="Copy link" onClick={() => void copyLink()}>
                                    {copied ? <IconCheck /> : <IconCopy />}
                                </Button>
                            </div>
                        ) : (
                            <Skeleton className="h-8 w-44" />
                        )}
                    </FlowStep>
                    <FlowStep index={2} state={opened ? "active" : "idle"} title="Paste the code" hint="Copy the authorization code shown after you approve, then paste it here.">
                        <Label htmlFor="claude-code" className="sr-only">Authorization code</Label>
                        <Input
                            id="claude-code"
                            ref={input}
                            className="h-10 w-full font-mono"
                            autoComplete="off"
                            spellCheck={false}
                            disabled={!flow}
                            placeholder="Paste the code from the sign-in page"
                            value={code}
                            aria-invalid={codeError !== null}
                            onChange={(e) => {
                                setCode(e.target.value);
                                setCodeError(null);
                            }}
                            onPaste={onPasteCode}
                            onKeyDown={(e) => e.key === "Enter" && void submit()}
                        />
                        {codeError && <p className="text-xs text-destructive">{codeError}</p>}
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="secondary" disabled={!flow} onClick={() => void pasteFromClipboard()}>
                                <IconClipboard />
                                Paste
                            </Button>
                            <Button disabled={!flow || sending || cooldown > 0 || !code.trim()} onClick={() => void submit()}>
                                {sending && <Spinner />}
                                {cooldown > 0 ? `Retry in ${cooldown}s` : "Submit code"}
                            </Button>
                        </div>
                    </FlowStep>
                </div>
            )}
        </AppDialog>
    );
}

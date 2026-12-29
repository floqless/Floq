import { canReadClipboard, copyText, pasteShortcut, readClipboardText } from "@/lib/clipboard";
import { useCallback, useEffect, useRef, useState, type ClipboardEvent } from "react";
import { IconCheck, IconClipboard, IconCopy, IconExternalLink } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import ClaudeOAuthDialog from "./claude-oauth-dialog";
import { OtherAccountHint, SameAccount } from "./other-account";
import { askWhichAccount, readLoginOutput } from "@/lib/login-output";
import { AppDialog, CodeBox, ErrorBanner, FlowStep } from "@/components/ui/app-dialog";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import IconBrandCodex from "@/components/ui/brand/IconBrandCodex";
import IconBrandAntigravity from "@/components/ui/brand/IconBrandAntigravity";
import { cn } from "cn";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import SessionTerminal from "@/components/agents/session-terminal";
import { openExternal } from "@/lib/open-external";
import { RuntimeError } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import { confirmProviderStatus } from "./use-provider-status";
import type { LoginProviderId, SessionSummary } from "@/lib/runtime/types";

const NAME: Record<LoginProviderId, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/** The account the user signs in with, as its maker calls it. */
export const LOGIN_ACCOUNT: Record<LoginProviderId, string> = { claude: "Claude account", codex: "ChatGPT account", antigravity: "Google account" };
/** Terminal output kept for reading: a whole sign-in screen, drawn more than once. */
const TAIL = 24_000;

interface Props {
    provider: LoginProviderId;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConnected?: () => void;
    addAccount?: boolean;
    /** Signing in again to this linked account. */
    relogin?: string;
}

function TerminalConnectDialog({ provider, open: isOpen, onOpenChange, onConnected, addAccount = false, relogin }: Props) {
    const { client } = useRuntime();
    const [session, setSession] = useState<SessionSummary | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [connected, setConnected] = useState(false);
    const [url, setUrl] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [linkCopied, setLinkCopied] = useState(false);
    const tail = useRef("");
    const sessionRef = useRef<SessionSummary | null>(null);
    sessionRef.current = session;
    const doneRef = useRef(false);
    const codeInput = useRef<HTMLInputElement>(null);
    const callbacks = useRef({ onConnected, onOpenChange });
    callbacks.current = { onConnected, onOpenChange };
    const startRef = useRef<{ key: string; client: NonNullable<typeof client>; promise: Promise<SessionSummary> } | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [gotOutput, setGotOutput] = useState(false);
    const [slow, setSlow] = useState(false);
    const [stopped, setStopped] = useState(false);
    const [finishing, setFinishing] = useState(false);
    const [deviceCode, setDeviceCode] = useState<string | null>(null);
    const [expiresMin, setExpiresMin] = useState<number | null>(null);
    const [opened, setOpened] = useState(false);
    const [showDetails, setShowDetails] = useState(false);
    const isCodex = provider === "codex";
    const [finishFailed, setFinishFailed] = useState(false);
    /** Linked already: the account the user signed in with instead of another one. */
    const [same, setSame] = useState<string | null>(null);
    const [loginFailed, setLoginFailed] = useState<string | null>(null);
    const [code, setCode] = useState("");
    const [sending, setSending] = useState(false);
    const [codeError, setCodeError] = useState<string | null>(null);

    // Start the hidden login session when the dialog opens.
    useEffect(() => {
        if (!isOpen || !client) return;
        let cancelled = false;
        doneRef.current = false;
        tail.current = "";
        setSession(null);
        setError(null);
        setConnected(false);
        setUrl(null);
        setGotOutput(false);
        setSlow(false);
        setStopped(false);
        setFinishing(false);
        setDeviceCode(null);
        setExpiresMin(null);
        setOpened(false);
        setFinishFailed(false);
        setSame(null);
        setLoginFailed(null);
        setCode("");
        setCodeError(null);
        // One login session per dialog open/attempt: StrictMode's mount, unmount, mount reuses the in-flight request.
        const key = provider + ":" + addAccount + ":" + attempt;
        if (startRef.current?.key !== key || startRef.current.client !== client) {
            startRef.current = { key, client, promise: client.providerLogin(provider, addAccount ? { addAccount: true } : undefined) };
        }
        const started = startRef.current;
        started.promise
            .then((s) => {
                if (!cancelled) setSession(s);
            })
            .catch((e) => {
                if (startRef.current === started) startRef.current = null;
                if (cancelled) return;
                setError(
                    e instanceof RuntimeError && (e.status === 404 || e.status === 405)
                        ? "Your runtime doesn't support this yet."
                        : errorMessage(e),
                );
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen, client, provider, addAccount, attempt]);

    // No output: hint after 20s, treat as failed after 60s. Exited/failed session: stopped.
    useEffect(() => {
        if (!session || gotOutput || connected) return;
        const hint = setTimeout(() => setSlow(true), 20_000);
        const fail = setTimeout(() => setStopped(true), 60_000);
        return () => {
            clearTimeout(hint);
            clearTimeout(fail);
        };
    }, [session, gotOutput, connected]);

    useEffect(() => {
        if (!session || connected || finishing) return;
        // Exit code 0 means the CLI finished its login; credentials are imported a moment later.
        if (session.state === "exited" && (isCodex || session.exitCode === 0)) setFinishing(true);
        else if (session.state === "exited" || session.state === "failed") setStopped(true);
    }, [session, connected, finishing, isCodex]);

    // Give the runtime time to import credentials after the CLI exits.
    useEffect(() => {
        if (!finishing || connected) return;
        const timer = setTimeout(() => setFinishFailed(true), isCodex ? 60_000 : 20_000);
        return () => clearTimeout(timer);
    }, [finishing, connected, isCodex]);

    const sessionId = session?.id;
    useEffect(() => {
        if (!isOpen || !client || !sessionId || finishFailed || connected || same !== null || (stopped && provider === "claude")) return;
        const started = startRef.current;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout>;
        let checkAttempt = provider !== "claude";
        const current = () => !cancelled && startRef.current === started;

        function complete(result?: { renewed?: boolean; label?: string }) {
            doneRef.current = true;
            if (addAccount && relogin === undefined && result?.renewed) setSame(result.label ?? "an account that is already here");
            else {
                setConnected(true);
                if (relogin !== undefined && addAccount && result?.renewed === false) toast.info("That was another account", { description: `${result.label ?? "It"} was added. ${relogin} still needs its sign-in.` });
                else toast.success(relogin !== undefined ? `${relogin} is signed in again` : addAccount ? `${NAME[provider]} account added` : NAME[provider] + " connected", { description: result?.label && relogin === undefined ? result.label : undefined });
            }
            window.dispatchEvent(new Event("floq:vault-changed"));
            callbacks.current.onConnected?.();
        }

        async function poll(runtime: NonNullable<typeof client>, id: string) {
            try {
                if (checkAttempt) {
                    const result = await runtime.providerLoginStatus(provider as "codex" | "antigravity", id).catch((error: unknown) => {
                        if (error instanceof RuntimeError && (error.status === 404 || error.status === 405)) return null;
                        throw error;
                    });
                    if (!current()) return;
                    if (result?.state === "connected") {
                        if (provider === "antigravity" || result.accountId === "primary") confirmProviderStatus(runtime, provider, { connected: true });
                        complete(result);
                        return;
                    }
                    if (result?.state === "failed" || (result === null && addAccount)) {
                        setLoginFailed(result === null ? `Update the Floq engine to link another ${LOGIN_ACCOUNT[provider]}.` : result.reason ?? `${NAME[provider]} sign-in did not complete. Try again.`);
                        return;
                    }
                    checkAttempt = result !== null;
                }
                if (!checkAttempt) {
                    const status = await runtime.providersStatus();
                    if (!current()) return;
                    if (status[provider]?.connected) {
                        confirmProviderStatus(runtime, provider, status[provider], status);
                        complete();
                        return;
                    }
                }
            } catch {
                // An unavailable status check can be retried while this attempt is open.
            }
            if (current()) timer = setTimeout(() => void poll(runtime, id), 1500);
        }

        void poll(client, sessionId);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [isOpen, client, sessionId, stopped, finishFailed, connected, same, provider, addAccount, relogin]);

    useEffect(() => {
        if (!connected || !isOpen) return;
        const timer = setTimeout(() => callbacks.current.onOpenChange(false), 1200);
        return () => clearTimeout(timer);
    }, [connected, isOpen]);

    const onOutput = useCallback((data: string) => {
        setGotOutput(true);
        tail.current = (tail.current + data).slice(-TAIL);
        const out = readLoginOutput(provider, tail.current);
        if (out.invalidCode) {
            setCodeError("That code wasn't accepted. Copy the whole code from the sign-in page and try again.");
            setSending(false);
        }
        if (out.loggedIn) setFinishing(true);
        if (out.failed) setLoginFailed(out.failed);
        if (out.deviceCode) setDeviceCode(out.deviceCode);
        if (out.expiresMin !== null) setExpiresMin(out.expiresMin);
        if (out.url) setUrl(addAccount ? askWhichAccount(out.url) : out.url);
    }, [provider, addAccount]);

    /** Deletes the login session this instance started (even if the request is still in flight). */
    function discardLogin() {
        const started = startRef.current;
        startRef.current = null;
        if (!started || doneRef.current) return;
        void started.promise.then((s) => started.client.deleteSession(s.id)).catch(() => {});
    }

    function close(next: boolean) {
        if (next) return onOpenChange(true);
        // Closing before connecting cancels the login session.
        discardLogin();
        onOpenChange(false);
    }

    async function copyDeviceCode(silent = false) {
        if (!deviceCode) return;
        try {
            await copyText(deviceCode);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
            if (silent) toast.success("Code copied", { description: "Paste it where the provider asks for it." });
        } catch {
            toast.error("Could not copy the code", { description: "Select the code and copy it manually." });
        }
    }

    async function copy() {
        if (!url) return;
        try {
            await copyText(url);
            setLinkCopied(true);
            setTimeout(() => setLinkCopied(false), 1500);
        } catch {
            toast.error("Could not copy the link", { description: "Use the button to open it in your browser instead." });
        }
    }

    const BrandIcon = provider === "claude" ? IconBrandClaude : provider === "antigravity" ? IconBrandAntigravity : IconBrandCodex;
    const failed = !connected && (error !== null || stopped || loginFailed !== null || finishFailed);
    const lastLines = readLoginOutput(provider, tail.current).lastLines;

    const cleanCode = (raw: string) =>
        [...raw]
            .filter((c) => c.trim() !== "")
            .join("")
            .replace(/^["']+|["']+$/g, "");

    async function pasteFromClipboard() {
        // Tauri reads the clipboard without a prompt; a browser relies on a normal paste event instead.
        if (!canReadClipboard()) {
            codeInput.current?.focus();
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

    function onPasteCode(event: ClipboardEvent<HTMLInputElement>) {
        const clean = cleanCode(event.clipboardData.getData("text"));
        if (clean.length >= 10) {
            event.preventDefault();
            setCode(clean);
            void submitCode(clean);
        }
    }

    async function submitCode(raw: string = code) {
        const current = sessionRef.current;
        if (!client || !current) return;
        // Strip all whitespace and surrounding quotes; send as plain input, not a bracketed paste.
        const clean = cleanCode(raw);
        if (!clean) return;
        setSending(true);
        setCodeError(null);
        tail.current = "";
        try {
            await client.sendInput(current.id, clean + String.fromCharCode(13));
            setCode("");
            // Stay "sending" until the CLI answers (invalid code message) or the status poll reports connected.
            setTimeout(() => setSending(false), 8000);
        } catch (e) {
            setSending(false);
            setCodeError(errorMessage(e));
        }
    }

    function retry() {
        discardLogin();
        setAttempt((n) => n + 1);
    }

    return (
        <AppDialog
            open={isOpen}
            onOpenChange={close}
            size="lg"
            icon={<BrandIcon />}
            title={relogin !== undefined ? "Sign in again" : addAccount ? `Add ${NAME[provider]} account` : "Connect " + NAME[provider]}
            description={relogin !== undefined ? `Use ${relogin}.` : addAccount ? `Sign in with the other ${LOGIN_ACCOUNT[provider]}.` : `Sign in with your ${LOGIN_ACCOUNT[provider]}.`}
            footer={
                <Button variant="secondary" onClick={() => close(false)}>
                    {connected || same !== null ? "Close" : "Cancel"}
                </Button>
            }
            footerStart={
                connected || failed || same !== null ? null : (
                    <span className="flex items-center gap-1.5">
                        <Spinner className="size-3" /> {finishing ? "Finishing sign-in..." : slow && !gotOutput ? "Still starting... this can take a moment on first use" : "Waiting for sign-in..."}
                    </span>
                )
            }
        >
            {failed ? (
                <div className="flex flex-col gap-3">
                    <ErrorBanner>{error ?? loginFailed ?? (finishFailed ? "Signed in, but the runtime didn't save the credentials. Try again." : "The sign-in terminal stopped.")}</ErrorBanner>
                    {!error && !loginFailed && !finishFailed && lastLines && (
                        <pre className="max-h-32 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap">{lastLines}</pre>
                    )}
                    <div>
                        <Button onClick={retry}>Try again</Button>
                    </div>
                </div>
            ) : same !== null ? (
                <SameAccount label={same} account={LOGIN_ACCOUNT[provider]} onRetry={retry} />
            ) : connected ? (
                <p className="flex items-center gap-2 text-sm">
                    <IconCheck className="size-4 text-emerald-500" />
                    {relogin !== undefined ? "Signed in." : addAccount ? `${NAME[provider]} account added.` : NAME[provider] + " is connected."}
                </p>
            ) : (
                <div className="flex flex-col gap-3">
                    {addAccount && <OtherAccountHint account={LOGIN_ACCOUNT[provider]} />}
                    {isCodex ? (
                        <>
                            <FlowStep index={1} state={opened || finishing ? "done" : "active"} title="Your one-time code" hint="Enter this code on the sign-in page.">
                                {deviceCode ? (
                                    <CodeBox code={deviceCode} copied={copied} onCopy={() => void copyDeviceCode()} />
                                ) : (
                                    <Skeleton className="mx-auto h-12 w-64" />
                                )}
                            </FlowStep>
                            <FlowStep index={2} state={finishing ? "done" : opened ? "active" : deviceCode ? "active" : "idle"} title="Open the sign-in page and approve" hint={expiresMin !== null ? "The code expires in " + expiresMin + " min." : "Approve access in your browser."}>
                                <div className="flex flex-wrap items-center gap-3">
                                    <Button
                                        disabled={!url}
                                        onClick={() => {
                                            if (!url) return;
                                            setOpened(true);
                                            if (deviceCode) void copyDeviceCode(true);
                                            void openExternal(url).catch((e) => toast.error("Could not open the browser", { description: errorMessage(e) }));
                                        }}
                                    >
                                        <IconExternalLink />
                                        Open sign-in page
                                    </Button>
                                    <Button variant="secondary" size="icon" aria-label="Copy link" title="Copy link" disabled={!url} onClick={() => void copy()}>
                                        {linkCopied ? <IconCheck /> : <IconCopy />}
                                    </Button>
                                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                                        <Spinner className="size-3" /> Waiting for you to approve...
                                    </p>
                                </div>
                            </FlowStep>
                        </>
                    ) : (
                        <>
                            <FlowStep index={1} state={url ? "done" : "active"} title="Open the sign-in link" hint={`Sign in with your ${LOGIN_ACCOUNT[provider]} and approve access.`}>
                                {url ? (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Button onClick={() => void openExternal(url).catch((e) => toast.error("Could not open the browser", { description: errorMessage(e) }))}>
                                            <IconExternalLink />
                                            Open sign-in page
                                        </Button>
                                        <Button variant="secondary" size="icon" aria-label="Copy link" onClick={() => void copy()}>
                                            {linkCopied ? <IconCheck /> : <IconCopy />}
                                        </Button>
                                    </div>
                                ) : (
                                    <Skeleton className="h-8 w-44" />
                                )}
                            </FlowStep>
                            <FlowStep index={2} state={url ? "active" : "idle"} title={provider === "antigravity" ? "Paste the code" : "Paste the code if asked"} hint={provider === "antigravity" ? "After you approve, copy the code shown on antigravity.google and paste it here." : "Copy the authorization code shown after you approve, then paste it here."}>
                                <Label htmlFor="auth-code" className="sr-only">Authorization code</Label>
                                <Input
                                    id="auth-code"
                                    ref={codeInput}
                                    onPaste={onPasteCode}
                                    className="h-10 w-full font-mono"
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder="Paste the code from the sign-in page"
                                    value={code}
                                    aria-invalid={codeError !== null}
                                    onChange={(e) => {
                                        setCode(e.target.value);
                                        setCodeError(null);
                                    }}
                                    onKeyDown={(e) => e.key === "Enter" && void submitCode()}
                                />
                                {codeError && <p className="text-xs text-destructive">{codeError}</p>}
                                <div className="flex flex-wrap items-center justify-end gap-2">
                                    <Button variant="secondary" onClick={() => void pasteFromClipboard()}>
                                        <IconClipboard />
                                        Paste
                                    </Button>
                                    <Button disabled={sending || !code.trim()} onClick={() => void submitCode()}>
                                        {sending && <Spinner />}
                                        Submit code
                                    </Button>
                                </div>
                            </FlowStep>
                        </>
                    )}
                    {isCodex && (
                        <Button variant="link" size="xs" type="button" className="self-start px-1 text-muted-foreground" onClick={() => setShowDetails((v) => !v)}>
                            {showDetails ? "Hide details" : "Show details"}
                        </Button>
                    )}
                    <div className={cn("overflow-hidden rounded-xl border border-border", isCodex && !showDetails && "hidden")}>
                        <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
                            <span className={cn("size-2 rounded-full", session ? "bg-emerald-500" : "bg-muted-foreground/40")} />
                            Terminal &middot; {provider} login
                        </div>
                        <div className="relative h-64">
                            {session ? (
                                <SessionTerminal
                                    sessionId={session.id}
                                    active
                                    embedded={{ session, onSession: setSession }}
                                    onOutput={onOutput}
                                />
                            ) : (
                                <div className="flex h-full items-center justify-center">
                                    <Spinner />
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </AppDialog>
    );
}

/** Claude uses the server-side OAuth flow; Codex (and older runtimes) use the terminal flow. */
export default function ConnectProviderDialog(props: Props) {
    const [fallback, setFallback] = useState(false);
    const unsupported = useCallback(() => setFallback(true), []);
    if (props.provider === "claude" && !fallback) {
        return <ClaudeOAuthDialog {...props} onUnsupported={unsupported} />;
    }
    return <TerminalConnectDialog {...props} />;
}

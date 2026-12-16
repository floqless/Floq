import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { isTauri } from "@tauri-apps/api/core";
import { IconArrowRight, IconCode, IconDeviceDesktop, IconFolder, IconLock, IconServer, IconTerminal2 } from "@tabler/icons-react";
import { RuntimeClient, RuntimeError, normalizeBaseUrl } from "@/lib/runtime/client";
import { Button } from "@/components/ui/button";
import IconBrandFloq from "@/components/ui/brand/IconBrandFloq";
import IconBrandFlowless from "@/components/ui/brand/IconBrandFlowless";
import { FloqSurface } from "@/components/ui/floq-surface";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import IconBrandCodex from "@/components/ui/brand/IconBrandCodex";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Spinner } from "@/components/ui/spinner";
import { defaultBaseUrl, useRuntime } from "@/lib/runtime/store";
import {
    LOCAL_RUNTIME_URL,
    formatLocalRuntimeStatus,
    getLocalRuntimeSetupToken,
    getLocalRuntimeStatus,
    isLocalRuntimeUrl,
    isVerifiedHealthyLocalUrl,
    loadPendingSetupEmail,
    savePendingSetupEmail,
    type LocalRuntimeAuthResolution,
    type LocalRuntimeStatus,
} from "@/lib/local-runtime";
import LocalRuntimeOnboarding, { type LocalOnboardingStage } from "./local-runtime-onboarding";
import {
    MIN_PASSWORD,
    emailSchema,
    invitationRegistrationSchema,
    passwordSchema,
    setupSchema,
    type EmailValues,
    type InvitationRegistrationValues,
    type PasswordValues,
    type SetupValues,
} from "./schemas";

type Mode = "choose" | "local" | "remote";
type Step = "email" | "password" | "setup" | "invite";

function hostOf(url: string): string {
    try {
        return new URL(normalizeBaseUrl(url)).host;
    } catch {
        return url;
    }
}

function messageOf(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

function RootError({ message }: { message?: string }) {
    if (!message) return null;
    return (
        <p role="alert" className="text-sm text-destructive">
            {message}
        </p>
    );
}

function SubmitButton({ busy, disabled, children }: { busy: boolean; disabled?: boolean; children: ReactNode }) {
    return (
        <Button type="submit" size="lg" className="auth-submit w-full" shimmer disabled={busy || disabled}>
            {busy && <Spinner />}
            {children}
            {!busy && <IconArrowRight aria-hidden="true" className="ml-auto size-4" />}
        </Button>
    );
}

function EmailStep({
    initialUrl,
    initialEmail,
    onDone,
    onSetup,
    onStartLocal,
    onSwitchMode,
}: {
    initialUrl: string;
    initialEmail: string;
    onDone: (values: EmailValues, step: "password" | "setup", setupToken?: string) => void;
    onSetup: (values: Partial<EmailValues>, setupToken?: string) => void;
    onStartLocal?: () => void;
    onSwitchMode?: () => void;
}) {
    const { lookup, changeServer } = useRuntime();
    const tauri = isTauri();
    const [editingUrl, setEditingUrl] = useState(initialUrl === "" || changeServer);
    const [localStopped, setLocalStopped] = useState(false);
    const form = useForm<EmailValues>({
        resolver: zodResolver(emailSchema),
        defaultValues: { serverUrl: initialUrl, email: initialEmail },
    });
    const { isSubmitting, errors } = form.formState;
    const currentUrl = form.watch("serverUrl");
    const showUrl = editingUrl || Boolean(errors.serverUrl);

    useEffect(() => {
        if (!tauri || !isLocalRuntimeUrl(currentUrl)) {
            setLocalStopped(false);
            return;
        }
        let cancelled = false;
        void getLocalRuntimeStatus()
            .then((status) => {
                if (!cancelled) setLocalStopped(!status.healthy);
            })
            .catch(() => {
                if (!cancelled) setLocalStopped(false);
            });
        return () => {
            cancelled = true;
        };
    }, [tauri, currentUrl]);

    async function lookupWithVerifiedLocalToken(serverUrl: string, email: string): Promise<{ step: "password" | "setup"; setupToken?: string }> {
        if (tauri && isLocalRuntimeUrl(serverUrl)) {
            const status = await getLocalRuntimeStatus().catch(() => null);
            if (isVerifiedHealthyLocalUrl(serverUrl, status)) {
                const token = await getLocalRuntimeSetupToken().catch(() => null);
                if (token) {
                    const result = await new RuntimeClient(normalizeBaseUrl(serverUrl)).setupLookup(email, token);
                    if (result.step === "setup") return { step: "setup", setupToken: token };
                    return { step: "password" };
                }
            }
        }
        return { step: await lookup(serverUrl, email) };
    }

    async function onSubmit(values: EmailValues) {
        try {
            const resolved = await lookupWithVerifiedLocalToken(values.serverUrl, values.email);
            onDone(values, resolved.step, resolved.setupToken);
        } catch (e) {
            form.setError("root", { message: messageOf(e) });
        }
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
                <div className="flex flex-col gap-4">
                    {showUrl ? (
                        <FormField
                            control={form.control}
                            name="serverUrl"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>Runtime URL</FormLabel>
                                    <FormControl>
                                        <Input
                                            inputMode="url"
                                            placeholder="https://runtime.example.com"
                                            autoFocus={initialUrl === "" || changeServer}
                                            {...field}
                                        />
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span>
                                Server: {hostOf(form.getValues("serverUrl"))} &middot;{" "}
                                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setEditingUrl(true)}>
                                    change
                                </Button>
                            </span>
                            {onSwitchMode && (
                                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onSwitchMode}>
                                    Run on this computer
                                </Button>
                            )}
                        </div>
                    )}
                    {localStopped && onStartLocal && (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-xs">
                            <span className="text-muted-foreground">Local runtime is not running yet.</span>
                            <Button type="button" variant="outline" size="sm" onClick={onStartLocal}>
                                Start local runtime
                            </Button>
                        </div>
                    )}
                    <FormField
                        control={form.control}
                        name="email"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>Email</FormLabel>
                                <FormControl>
                                    <Input type="email" autoComplete="email" autoFocus={initialUrl !== "" && !changeServer} {...field} />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </div>
                <RootError message={errors.root?.message} />
                <SubmitButton busy={isSubmitting}>Continue</SubmitButton>
                {showUrl && onSwitchMode && (
                    <Button type="button" variant="ghost" disabled={isSubmitting} onClick={onSwitchMode}>
                        Run Floq on this computer instead
                    </Button>
                )}
                <div className="auth-invitation">
                    <span>First run of this runtime?</span>
                    <Button
                        type="button"
                        variant="link"
                        className="h-auto px-1"
                        disabled={isSubmitting}
                        onClick={async () => {
                            if (!(await form.trigger("serverUrl"))) return;
                            const values = form.getValues();
                            if (tauri && values.email.trim() && isLocalRuntimeUrl(values.serverUrl)) {
                                try {
                                    const resolved = await lookupWithVerifiedLocalToken(values.serverUrl, values.email);
                                    if (resolved.step === "setup" && resolved.setupToken) {
                                        onSetup(values, resolved.setupToken);
                                        return;
                                    }
                                } catch {
                                    /* fall through to manual setup step */
                                }
                            }
                            onSetup(values);
                        }}
                    >
                        Set up the administrator
                    </Button>
                </div>
            </form>
        </Form>
    );
}

function PasswordStep({ serverUrl, email, invitationToken, onDiscardInvitation }: { serverUrl: string; email: string; invitationToken?: string; onDiscardInvitation?: () => void }) {
    const { signIn } = useRuntime();
    const form = useForm<PasswordValues>({
        resolver: zodResolver(passwordSchema),
        defaultValues: { password: "" },
    });
    const { isSubmitting, errors } = form.formState;

    async function onSubmit(values: PasswordValues) {
        try {
            await signIn({ baseUrl: serverUrl, email, password: values.password, invitationToken });
        } catch (e) {
            form.setError("root", { message: messageOf(e) });
        }
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
                <FormField
                    control={form.control}
                    name="password"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>Password</FormLabel>
                            <FormControl>
                                <PasswordInput autoComplete="current-password" autoFocus {...field} />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />
                <RootError message={errors.root?.message} />
                {invitationToken && onDiscardInvitation && (
                    <Button type="button" variant="ghost" disabled={isSubmitting} onClick={onDiscardInvitation}>
                        Sign in without joining for now
                    </Button>
                )}
                <SubmitButton busy={isSubmitting}>Sign in</SubmitButton>
            </form>
        </Form>
    );
}

function InvitationRegistrationStep({
    serverUrl,
    onBack,
    onExistingAccount,
}: {
    serverUrl: string;
    onBack: (email: string, runtimeUrl: string) => void;
    onExistingAccount: (email: string, token: string, runtimeUrl: string) => void;
}) {
    const { signIn } = useRuntime();
    const form = useForm<InvitationRegistrationValues>({
        resolver: zodResolver(invitationRegistrationSchema),
        defaultValues: { serverUrl, token: "", email: "", name: "", password: "", confirm: "" },
    });
    const { isSubmitting, errors } = form.formState;
    const existing = errors.root?.type === "invitation_account_exists";

    async function onSubmit(values: InvitationRegistrationValues) {
        const baseUrl = normalizeBaseUrl(values.serverUrl);
        try {
            await new RuntimeClient(baseUrl).registerWithOrganizationInvitation({
                token: values.token.trim(),
                email: values.email.trim(),
                name: values.name.trim(),
                password: values.password,
            });
            form.setValue("token", "");
            form.setValue("password", "");
            form.setValue("confirm", "");
            try {
                await signIn({ baseUrl, email: values.email.trim(), password: values.password });
            } catch {
                form.setError("root", { message: "Your account was created and you joined the organization. Sign in to continue." });
            }
        } catch (error) {
            if (error instanceof RuntimeError && error.code === "invitation_account_exists") {
                form.setError("root", { type: error.code, message: error.message });
            } else {
                form.setError("root", { message: messageOf(error) });
            }
        }
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">Use the email address on your invitation to create an account and join the organization.</p>
                <div className="flex flex-col gap-3">
                    <FormField control={form.control} name="serverUrl" render={({ field }) => (
                        <FormItem><FormLabel>Runtime URL</FormLabel><FormControl><Input inputMode="url" autoComplete="url" placeholder="https://runtime.example.com" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="token" render={({ field }) => (
                        <FormItem><FormLabel>Invitation token</FormLabel><FormControl><Input autoComplete="off" autoFocus {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="email" render={({ field }) => (
                        <FormItem><FormLabel>Email</FormLabel><FormControl><Input type="email" autoComplete="email" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="name" render={({ field }) => (
                        <FormItem><FormLabel>Name</FormLabel><FormControl><Input autoComplete="name" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="password" render={({ field }) => (
                        <FormItem>
                            <FormLabel>Password</FormLabel><FormControl><PasswordInput autoComplete="new-password" {...field} /></FormControl>
                            {errors.password ? <FormMessage /> : <FormDescription>At least {MIN_PASSWORD} characters.</FormDescription>}
                        </FormItem>
                    )} />
                    <FormField control={form.control} name="confirm" render={({ field }) => (
                        <FormItem><FormLabel>Confirm password</FormLabel><FormControl><PasswordInput autoComplete="new-password" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                </div>
                <RootError message={errors.root?.message} />
                {existing && <Button type="button" variant="outline" disabled={isSubmitting} onClick={() => onExistingAccount(form.getValues("email"), form.getValues("token"), form.getValues("serverUrl"))}>Sign in and accept invitation</Button>}
                <SubmitButton busy={isSubmitting}>Create account and join</SubmitButton>
                <Button type="button" variant="ghost" disabled={isSubmitting} onClick={() => onBack(form.getValues("email"), form.getValues("serverUrl"))}>Back to sign in</Button>
            </form>
        </Form>
    );
}

function SetupStep({
    serverUrl,
    email,
    initialSetupToken,
    onBack,
    onDone,
}: {
    serverUrl: string;
    email: string;
    initialSetupToken?: string | null;
    onBack: (email: string) => void;
    onDone?: () => void;
}) {
    const { setupAdmin } = useRuntime();
    const form = useForm<SetupValues>({
        resolver: zodResolver(setupSchema),
        defaultValues: { email, setupToken: initialSetupToken ?? "", name: "", companyName: "", password: "", confirm: "" },
    });
    const { isSubmitting, errors } = form.formState;

    async function onSubmit(values: SetupValues) {
        try {
            await setupAdmin({
                baseUrl: serverUrl,
                email: values.email,
                setupToken: values.setupToken,
                password: values.password,
                name: values.name?.trim() || undefined,
                companyName: values.companyName?.trim() || undefined,
            });
            savePendingSetupEmail(null);
            onDone?.();
        } catch (e) {
            if (e instanceof RuntimeError && (e.status === 403 || e.status === 409)) {
                // One answer for "no such account", "already claimed" and "bad token": do not hint which.
                form.setError("setupToken", { message: "Setup is not available, or the setup token is missing, wrong or already used." });
                return;
            }
            form.setError("root", { message: messageOf(e) });
        }
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
                <div className="flex flex-col gap-4">
                    <FormField
                        control={form.control}
                        name="setupToken"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>Setup token</FormLabel>
                                <FormControl>
                                    <Input autoComplete="off" autoCapitalize="off" spellCheck={false} autoFocus={!initialSetupToken} {...field} />
                                </FormControl>
                                <FormDescription>
                                    {initialSetupToken
                                        ? "Prefilled in memory from your local runtime for this setup."
                                        : "Printed once in the runtime logs at start (look for FLOQ SETUP TOKEN). It works once."}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="email"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>Administrator email</FormLabel>
                                <FormControl>
                                    <Input type="email" autoComplete="email" {...field} />
                                </FormControl>
                                <FormDescription>Must match FLOQ_BOOTSTRAP_ADMIN_EMAIL on the runtime.</FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="name"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>Name (optional)</FormLabel>
                                <FormControl>
                                    <Input autoComplete="name" autoFocus={Boolean(initialSetupToken)} {...field} />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="companyName"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>Company name</FormLabel>
                                <FormControl>
                                    <Input autoComplete="organization" {...field} />
                                </FormControl>
                                <FormDescription>Optional. If blank, your first organization uses your name.</FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="password"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>Password</FormLabel>
                                <FormControl>
                                    <PasswordInput autoComplete="new-password" {...field} />
                                </FormControl>
                                {errors.password ? (
                                    <FormMessage />
                                ) : (
                                    <FormDescription>At least {MIN_PASSWORD} characters.</FormDescription>
                                )}
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="confirm"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>Confirm password</FormLabel>
                                <FormControl>
                                    <PasswordInput autoComplete="new-password" {...field} />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </div>
                <RootError message={errors.root?.message} />
                <SubmitButton busy={isSubmitting}>Create administrator</SubmitButton>
                <Button type="button" variant="ghost" disabled={isSubmitting} onClick={() => onBack(form.getValues("email"))}>Back to sign in</Button>
            </form>
        </Form>
    );
}

/** Dedicated sign-in surface; account and invitation flows share the same form owner. */
export default function LoginScreen() {
    const tauri = isTauri();
    const { changeServer, serverChangeTarget } = useRuntime();
    const [initialUrl] = useState(defaultBaseUrl);
    const [mode, setMode] = useState<Mode>(() => {
        if (!tauri) return "remote";
        if (changeServer && serverChangeTarget) return serverChangeTarget;
        if (initialUrl === "") return "choose";
        return "remote";
    });
    const [localStage, setLocalStage] = useState<LocalOnboardingStage>("checking");
    const [localStatus, setLocalStatus] = useState<LocalRuntimeStatus | null>(null);
    const [step, setStep] = useState<Step>("email");
    const [serverUrl, setServerUrl] = useState(initialUrl);
    const [email, setEmail] = useState("");
    // Kept strictly in memory for verified healthy local onboarding; cleared on exit/completion.
    const [prefilledSetupToken, setPrefilledSetupToken] = useState<string | null>(null);
    const [pendingInvitationToken, setPendingInvitationToken] = useState<string | null>(null);

    useEffect(() => {
        if (!tauri) return;
        let cancelled = false;
        const pendingEmail = loadPendingSetupEmail();
        void getLocalRuntimeStatus()
            .then((status) => {
                if (cancelled) return;
                setLocalStatus(status);
                if (!changeServer && initialUrl === "" && pendingEmail && status.engine) {
                    setMode("local");
                }
            })
            .catch(() => {
                /* status check best-effort on choose screen */
            });
        return () => {
            cancelled = true;
        };
    }, [tauri, changeServer, initialUrl]);

    const localSubtitle =
        localStage === "missing_docker"
            ? "Install Docker to run Floq Runtime on this computer."
            : localStage === "needs_install"
              ? "Enter the administrator email to prepare your local runtime."
              : localStage === "pulling"
                ? "Pulling the Floq Runtime image."
                : localStage === "starting"
                  ? "Starting the local runtime and checking health."
                  : localStage === "error"
                    ? "Could not start the local runtime."
                    : "Checking Docker and any existing local runtime.";

    const heading =
        mode === "choose"
            ? "Get started with Floq"
            : mode === "local"
              ? localStage === "missing_docker"
                  ? "Docker is required"
                  : localStage === "needs_install"
                    ? "Run Floq on this computer"
                    : localStage === "pulling"
                      ? "Downloading local runtime"
                      : localStage === "starting"
                        ? "Starting local runtime"
                        : localStage === "error"
                          ? "Local runtime unavailable"
                          : "Checking this computer"
              : step === "invite"
                ? "Join an organization"
                : step === "setup"
                  ? "Set up your administrator"
                  : step === "password"
                    ? "Welcome back"
                    : "Sign in to Floq";

    const subtitle =
        mode === "choose"
            ? "Run Floq on this computer or connect to a server you host."
            : mode === "local"
              ? localSubtitle
              : step === "invite"
                ? "Use the invitation token from your organization owner."
                : step === "setup"
                  ? prefilledSetupToken
                      ? "Create the administrator account for your local runtime."
                      : "Enter the setup token from the runtime logs. This email becomes the administrator account."
                  : step === "password"
                    ? "Enter your password to continue."
                    : "Connect to your Floq Runtime to run agents in the cloud.";

    // Progress changes re-render this screen. Keep the child’s startup effect stable.
    const handleLocalReady = useCallback((resolution: LocalRuntimeAuthResolution) => {
        setServerUrl(resolution.url);
        setEmail(resolution.email);
        setMode("remote");
        if (resolution.kind === "setup") {
            setPrefilledSetupToken(resolution.setupToken);
            setStep("setup");
        } else {
            setPrefilledSetupToken(null);
            setStep("email");
        }
    }, []);

    const localChoiceSummary = localStatus
        ? localStatus.installed
            ? `${formatLocalRuntimeStatus(localStatus)} · ${localStatus.url || LOCAL_RUNTIME_URL}`
            : localStatus.engine
              ? `${localStatus.engine}${localStatus.version ? ` ${localStatus.version}` : ""} · ${LOCAL_RUNTIME_URL}`
              : "Requires Docker · 127.0.0.1:8787"
        : "Runs a local Floq Runtime in Docker on this machine.";

    return (
        <section className="auth-screen" aria-label="Floq sign in">
            <div className="auth-layout">
                <div className="auth-story">
                    <div className="auth-wordmark"><span className="auth-logo"><IconBrandFloq size={28} /></span><span>Floq</span></div>
                    <h2>Your agents.<br />One workspace.</h2>
                    <p className="auth-story-description">Bring your projects, Claude Code, and Codex together.</p>
                    <FloqSurface className="auth-workflow rounded-[18px]" aria-label="How Floq works">
                        <div className="auth-workflow-row"><span className="auth-workflow-icon"><IconFolder size={19} /></span><div><strong>Bring your project</strong><span>Start with the code you call home.</span></div></div>
                        <div className="auth-workflow-row"><span className="auth-workflow-icon"><IconCode size={19} /></span><div><strong>Give your agents a direction</strong><span>Build with Claude Code and Codex.</span></div></div>
                        <div className="auth-workflow-row"><span className="auth-workflow-icon"><IconTerminal2 size={19} /></span><div><strong>Keep the work in view</strong><span>Follow every task, terminal, and change.</span></div></div>
                    </FloqSurface>
                    <div className="auth-providers"><span className="inline-flex items-center gap-2"><IconBrandClaude className="size-4" />Claude Code</span><span className="inline-flex items-center gap-2"><IconBrandCodex className="size-4" />Codex</span><span className="auth-provider-note">Your runtime. Your workspace.</span></div>
                </div>
                <FloqSurface className="auth-card rounded-[24px]">
                    <div className="auth-form-heading">
                        <span className="auth-form-symbol"><IconLock size={21} aria-hidden="true" /></span>
                        <h1 className="text-[1.65rem] font-semibold tracking-tight leading-tight">{heading}</h1>
                        <p className="text-sm leading-relaxed text-muted-foreground">{subtitle}</p>
                        {mode === "remote" && step === "password" && (
                            <div className="flex items-center gap-2 rounded-full bg-muted px-3 py-1 text-xs">
                                <span className="max-w-56 truncate">{email}</span>
                                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs text-muted-foreground" onClick={() => setStep("email")}>
                                    change
                                </Button>
                            </div>
                        )}
                    </div>

                    {mode === "choose" && (
                        <div className="flex flex-col gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    setPrefilledSetupToken(null);
                                    setMode("local");
                                }}
                                className="flex w-full items-center gap-3 rounded-xl border border-border bg-card/60 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40 text-foreground">
                                    <IconDeviceDesktop className="size-4" aria-hidden="true" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-medium text-foreground">Run Floq on this computer</span>
                                    <span className="mt-0.5 block text-xs text-muted-foreground">{localChoiceSummary}</span>
                                </span>
                                <IconArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setPrefilledSetupToken(null);
                                    setStep("email");
                                    setMode("remote");
                                }}
                                className="flex w-full items-center gap-3 rounded-xl border border-border bg-card/60 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40 text-foreground">
                                    <IconServer className="size-4" aria-hidden="true" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-medium text-foreground">Connect to a server</span>
                                    <span className="mt-0.5 block text-xs text-muted-foreground">Sign in to a self-hosted Floq Runtime URL.</span>
                                </span>
                                <IconArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            </button>
                        </div>
                    )}

                    {mode === "local" && (
                        <LocalRuntimeOnboarding
                            onBack={() => {
                                setPrefilledSetupToken(null);
                                setMode("choose");
                            }}
                            onConnectRemote={() => {
                                setPrefilledSetupToken(null);
                                setStep("email");
                                setMode("remote");
                            }}
                            onReady={handleLocalReady}
                            onStageChange={setLocalStage}
                        />
                    )}

                    {mode === "remote" && (
                        <div key={step} className="auth-form-content">
                            {step === "email" && (
                                <EmailStep
                                    initialUrl={serverUrl}
                                    initialEmail={email}
                                    onDone={(values, next, setupToken) => {
                                        setServerUrl(values.serverUrl);
                                        setEmail(values.email);
                                        setPrefilledSetupToken(next === "setup" ? (setupToken ?? null) : null);
                                        if (pendingInvitationToken && values.email.trim().toLowerCase() !== email.trim().toLowerCase()) setPendingInvitationToken(null);
                                        setStep(next);
                                    }}
                                    onSetup={(values, setupToken) => {
                                        if (values.serverUrl) setServerUrl(values.serverUrl);
                                        setEmail(values.email ?? "");
                                        setPrefilledSetupToken(setupToken ?? null);
                                        setStep("setup");
                                    }}
                                    onStartLocal={tauri ? () => {
                                        setPrefilledSetupToken(null);
                                        setMode("local");
                                    } : undefined}
                                    onSwitchMode={tauri ? () => {
                                        setPrefilledSetupToken(null);
                                        setMode("choose");
                                    } : undefined}
                                />
                            )}
                            {step === "password" && <PasswordStep serverUrl={serverUrl} email={email} invitationToken={pendingInvitationToken ?? undefined} onDiscardInvitation={() => setPendingInvitationToken(null)} />}
                            {step === "setup" && (
                                <SetupStep
                                    key={`${serverUrl}:${email}:${prefilledSetupToken ?? ""}`}
                                    serverUrl={serverUrl}
                                    email={email}
                                    initialSetupToken={prefilledSetupToken}
                                    onBack={(next) => {
                                        setPrefilledSetupToken(null);
                                        setEmail(next);
                                        setStep("email");
                                    }}
                                    onDone={() => setPrefilledSetupToken(null)}
                                />
                            )}
                            {step === "invite" && (
                                <InvitationRegistrationStep
                                    serverUrl={serverUrl}
                                    onBack={(invitedEmail, invitedRuntimeUrl) => {
                                        setPrefilledSetupToken(null);
                                        setServerUrl(invitedRuntimeUrl);
                                        setEmail(invitedEmail.trim());
                                        setPendingInvitationToken(null);
                                        setStep("email");
                                    }}
                                    onExistingAccount={(invitedEmail, token, invitedRuntimeUrl) => {
                                        setPrefilledSetupToken(null);
                                        setServerUrl(invitedRuntimeUrl);
                                        setEmail(invitedEmail.trim());
                                        setPendingInvitationToken(token.trim());
                                        setStep("email");
                                    }}
                                />
                            )}
                        </div>
                    )}

                    {(mode === "choose" || (mode === "remote" && step === "email")) && (
                        <div className="auth-invitation">
                            <span>Invited to an organization?</span>
                            <Button
                                type="button"
                                variant="link"
                                className="h-auto px-1"
                                onClick={() => {
                                    setPrefilledSetupToken(null);
                                    setMode("remote");
                                    setStep("invite");
                                }}
                            >
                                Join with an invitation
                            </Button>
                        </div>
                    )}

                    <div className="auth-card-footer"><IconServer size={14} aria-hidden="true" /><span>Connected through your Floq Runtime</span></div>
                </FloqSurface>
                <p className="auth-credit">Powered by <IconBrandFlowless size={14} /> Flowless</p>
            </div>
        </section>
    );
}

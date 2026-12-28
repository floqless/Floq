import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { isTauri } from "@tauri-apps/api/core";
import { IconArrowRight, IconDeviceDesktop, IconServer } from "@/components/icons";
import { RuntimeClient, RuntimeError, normalizeBaseUrl } from "@/lib/runtime/client";
import { Button } from "@/components/ui/button";
import IconBrandFlowless from "@/components/ui/brand/IconBrandFlowless";
import { DecorativeBird, FlockWire } from "@/components/agents/flock-wire";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import IconBrandCodex from "@/components/ui/brand/IconBrandCodex";
import IconBrandGemini from "@/components/ui/brand/IconBrandGemini";
import IconBrandOpencode from "@/components/ui/brand/IconBrandOpencode";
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
    isLoopbackUrl,
    isVerifiedHealthyLocalUrl,
    loadPendingSetupEmail,
    opensLocalRuntime,
    savePendingSetupEmail,
    type LocalRuntimeAuthResolution,
    type LocalRuntimeStatus,
} from "@/lib/local-runtime";
import { AuthActions, AuthFooterSlot } from "./auth-actions";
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

function SubmitButton({ form, busy, disabled, children }: { form: string; busy: boolean; disabled?: boolean; children: ReactNode }) {
    return (
        <Button type="submit" form={form} size="lg" className="auth-submit" disabled={busy || disabled}>
            {busy && <Spinner />}
            {children}
            {!busy && <IconArrowRight aria-hidden="true" className="size-4" />}
        </Button>
    );
}

/** What the runtime said about first-run setup. `askSetup`: it is too old to say, so the person has to. */
type Found = { step: "password" | "setup"; setupToken?: string; askSetup?: boolean };

function EmailStep({
    initialUrl,
    initialEmail,
    onDone,
    onStartLocal,
    onSwitchMode,
}: {
    initialUrl: string;
    initialEmail: string;
    onDone: (values: EmailValues, found: Found) => void;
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
    const formId = useId();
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

    async function lookupWithVerifiedLocalToken(serverUrl: string, email: string): Promise<Found> {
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
        const { step, needsSetup } = await lookup(serverUrl, email);
        return { step: needsSetup ? "setup" : step, askSetup: needsSetup === undefined };
    }

    async function onSubmit(values: EmailValues) {
        try {
            onDone(values, await lookupWithVerifiedLocalToken(values.serverUrl, values.email));
        } catch (e) {
            form.setError("root", { message: messageOf(e) });
        }
    }

    return (
        <Form {...form}>
            <form id={formId} onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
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
                        <div className="flex items-center justify-between gap-2 rounded-xl bg-panel px-3 py-2.5 text-xs">
                            <span className="text-muted-foreground">Local runtime is not running yet.</span>
                            <Button type="button" variant="secondary" size="sm" onClick={onStartLocal}>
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
                <AuthActions>
                    <RootError message={errors.root?.message} />
                    <SubmitButton form={formId} busy={isSubmitting}>Continue</SubmitButton>
                    {showUrl && onSwitchMode && (
                        <Button type="button" size="lg" variant="secondary" disabled={isSubmitting} onClick={onSwitchMode}>
                            Run Floq on this computer instead
                        </Button>
                    )}
                </AuthActions>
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
    const formId = useId();

    async function onSubmit(values: PasswordValues) {
        try {
            await signIn({ baseUrl: serverUrl, email, password: values.password, invitationToken });
        } catch (e) {
            form.setError("root", { message: messageOf(e) });
        }
    }

    return (
        <Form {...form}>
            <form id={formId} onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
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
                <AuthActions>
                    <RootError message={errors.root?.message} />
                    {invitationToken && onDiscardInvitation && (
                        <Button type="button" variant="ghost" disabled={isSubmitting} onClick={onDiscardInvitation}>
                            Sign in without joining for now
                        </Button>
                    )}
                    <SubmitButton form={formId} busy={isSubmitting}>Sign in</SubmitButton>
                </AuthActions>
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
    const formId = useId();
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
            <form id={formId} onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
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
                <AuthActions>
                    <RootError message={errors.root?.message} />
                    {existing && <Button type="button" variant="secondary" disabled={isSubmitting} onClick={() => onExistingAccount(form.getValues("email"), form.getValues("token"), form.getValues("serverUrl"))}>Sign in and accept invitation</Button>}
                    <Button type="button" size="lg" variant="secondary" disabled={isSubmitting} onClick={() => onBack(form.getValues("email"), form.getValues("serverUrl"))}>Back to sign in</Button>
                    <SubmitButton form={formId} busy={isSubmitting}>Create account and join</SubmitButton>
                </AuthActions>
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
    const formId = useId();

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
            <form id={formId} onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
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
                <AuthActions>
                    <RootError message={errors.root?.message} />
                    <Button type="button" size="lg" variant="secondary" disabled={isSubmitting} onClick={() => onBack(form.getValues("email"))}>Back to sign in</Button>
                    <SubmitButton form={formId} busy={isSubmitting}>Create administrator</SubmitButton>
                </AuthActions>
            </form>
        </Form>
    );
}

/** Dedicated sign-in surface; account and invitation flows share the same form owner. */
/** Seeds of the birds on the sign-in wire: fixed, so the picture never changes between visits. */
const FLOCK = ["wren", "heron", "lark", "crane", "tern", "dove"];

export default function LoginScreen() {
    const tauri = isTauri();
    const { changeServer, serverChangeTarget } = useRuntime();
    const [initialUrl] = useState(defaultBaseUrl);
    const [mode, setMode] = useState<Mode>(() => {
        if (!tauri) return "remote";
        if (changeServer && serverChangeTarget) return serverChangeTarget;
        // The runtime on this computer has no password: start it and open it again.
        if (opensLocalRuntime() && (initialUrl === "" || isLoopbackUrl(initialUrl))) return "local";
        if (initialUrl === "") return "choose";
        return "remote";
    });
    const [footer, setFooter] = useState<HTMLElement | null>(null);
    const [localStage, setLocalStage] = useState<LocalOnboardingStage>("checking");
    const [localStatus, setLocalStatus] = useState<LocalRuntimeStatus | null>(null);
    const [step, setStep] = useState<Step>("email");
    const [askSetup, setAskSetup] = useState(false);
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
                if (!changeServer && initialUrl === "" && pendingEmail && status.installed) {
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
        localStage === "docker_closed"
            ? "Your projects on this computer are in Docker."
            : localStage === "needs_install"
              ? "Your projects and agents stay on this computer. No account needed."
              : localStage === "memory"
                ? "Agents can keep what they learn in a Redis or Dragonfly database."
              : localStage === "pulling"
                ? "You can leave this open and do something else."
                : localStage === "starting"
                  ? "The first start takes a minute or two."
                  : localStage === "error"
                    ? "Floq could not start on this computer."
                    : "Looking at what this computer has and for an earlier setup.";

    const heading =
        mode === "choose"
            ? "Get started with Floq"
            : mode === "local"
              ? localStage === "docker_closed"
                  ? "Docker is closed"
                  : localStage === "needs_install"
                    ? "Run Floq on this computer"
                    : localStage === "memory"
                    ? "Agent memory"
                    : localStage === "pulling"
                      ? "Setting up Floq"
                      : localStage === "starting"
                        ? "Starting Floq"
                        : localStage === "error"
                          ? "Something went wrong"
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
            : localStatus.options && [localStatus.options.wsl, localStatus.options.native].every((engine) => engine.state === "unsupported")
              ? "Uses Docker. No account needed."
              : "With WSL, Docker or directly on Windows. No account needed."
        : "No account needed.";

    return (
        <section className="auth-screen" aria-label="Floq sign in">
            <div className="auth-layout">
                <div className="auth-story">
                    <div className="auth-story-main">
                        <h2>Your agents.<br />One workspace.</h2>
                        <p className="auth-story-description">Bring your projects and coding agents together.</p>
                        <FlockWire className="mt-10" size={64} sag={76} birds={FLOCK.map((seed) => ({ key: seed, node: <DecorativeBird seed={seed} /> }))} />
                    </div>
                    <div className="auth-providers">
                        <span><IconBrandClaude className="size-4" />Claude Code</span>
                        <span><IconBrandCodex className="size-4" />Codex</span>
                        <span><IconBrandGemini className="size-4" />Gemini</span>
                        <span><IconBrandOpencode className="size-4" />OpenCode</span>
                    </div>
                </div>
                <div className="auth-panel">
                <header className="auth-panel-bar">
                    <div className="auth-form-heading">
                        <h1 className="page-heading">{heading}</h1>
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
                </header>
                <div className="auth-panel-body">
                <AuthFooterSlot.Provider value={footer}>
                <div className="auth-card">
                    {mode === "choose" && (
                        <div className="flex flex-col gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    setPrefilledSetupToken(null);
                                    setMode("local");
                                }}
                                className="flex w-full items-center gap-3 rounded-xl bg-panel p-4 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <span className="flex shrink-0 items-center justify-center text-muted-foreground">
                                    <IconDeviceDesktop className="size-6" stroke={1.5} aria-hidden="true" />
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
                                className="flex w-full items-center gap-3 rounded-xl bg-panel p-4 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <span className="flex shrink-0 items-center justify-center text-muted-foreground">
                                    <IconServer className="size-6" stroke={1.5} aria-hidden="true" />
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
                                    onDone={(values, { step: next, setupToken, askSetup: ask }) => {
                                        setAskSetup(Boolean(ask));
                                        setServerUrl(values.serverUrl);
                                        setEmail(values.email);
                                        setPrefilledSetupToken(next === "setup" ? (setupToken ?? null) : null);
                                        if (pendingInvitationToken && values.email.trim().toLowerCase() !== email.trim().toLowerCase()) setPendingInvitationToken(null);
                                        setStep(next);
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
                            {step === "password" && askSetup && (
                                <div className="auth-invitation">
                                    <span>First run of this runtime?</span>
                                    <Button type="button" variant="link" className="h-auto px-1" onClick={() => setStep("setup")}>Set up the administrator</Button>
                                </div>
                            )}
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
                </div>
                </AuthFooterSlot.Provider>
                </div>
                <footer className="auth-panel-bar">
                    <div ref={setFooter} className="auth-actions" />
                    <div className="auth-card-footer"><span className="auth-credit">Powered by <IconBrandFlowless size={14} /> Flowless</span></div>
                </footer>
                </div>
            </div>
        </section>
    );
}

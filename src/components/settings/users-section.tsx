import { useCallback, useEffect, useMemo, useState } from "react";
import { IconRefresh } from "@/components/icons";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { LoadingState, Spinner } from "@/components/ui/spinner";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { AdminUser, UserRole } from "@/lib/runtime/admin-types";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

/** Administrator-only user list with promote/demote. The server enforces the admin check and the last-admin rule. */
export default function UsersSection() {
    const { client } = useRuntime();
    const [users, setUsers] = useState<AdminUser[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [pending, setPending] = useState<{ user: AdminUser; role: UserRole } | null>(null);

    const load = useCallback(async () => {
        if (!client) return;
        setLoading(true);
        setLoadError(null);
        try {
            setUsers(await client.adminUsers());
        } catch (e) {
            const message = errorMessage(e);
            setLoadError(message);
            toast.error("Could not load users", { description: message });
        } finally {
            setLoading(false);
        }
    }, [client]);

    useEffect(() => {
        void load();
    }, [load]);

    const sortedUsers = useMemo(() => {
        if (!users) return null;
        return [...users].sort((a, b) => {
            if (a.role !== b.role) return a.role === "admin" ? -1 : 1;
            return (a.name || a.email).localeCompare(b.name || b.email, undefined, { sensitivity: "base" });
        });
    }, [users]);

    async function change(user: AdminUser, role: UserRole) {
        if (!client) return;
        setBusyId(user.id);
        try {
            await client.setUserRole(user.id, role);
            toast.success(role === "admin" ? `${user.name} is now an administrator` : `${user.name} is no longer an administrator`, {
                description: role === "admin" ? "They can manage users and settings." : "They can no longer manage users or settings.",
            });
            await load();
        } catch (e) {
            toast.error("Could not change role", { description: errorMessage(e) });
        } finally {
            setBusyId(null);
        }
    }

    return (
        <SettingsPage title="Users" description="Everyone with an account on this runtime. Administrators can manage users and update the runtime.">
            <SettingsGroup>
                {!sortedUsers && !loadError && (
                    <LoadingState label="Loading users…" className="min-h-32" />
                )}
                {!sortedUsers && loadError && (
                    <Empty className="min-h-32 flex-none border-0 bg-transparent p-5">
                        <EmptyHeader>
                            <EmptyTitle>Could not load users</EmptyTitle>
                            <EmptyDescription>{loadError}</EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                            <Button type="button" variant="secondary" size="sm" disabled={loading} onClick={() => void load()}>
                                <IconRefresh aria-hidden="true" />
                                Retry
                            </Button>
                        </EmptyContent>
                    </Empty>
                )}
                {sortedUsers?.length === 0 && (
                    <Empty className="min-h-32 flex-none border-0 bg-transparent p-5">
                        <EmptyHeader>
                            <EmptyTitle>No users found</EmptyTitle>
                            <EmptyDescription>Accounts created on this runtime appear here.</EmptyDescription>
                        </EmptyHeader>
                    </Empty>
                )}
                {sortedUsers?.map((user) => (
                    <SettingRow
                        key={user.id}
                        label={
                            <span className="flex items-center gap-2">
                                {user.name}
                                {user.role === "admin" && <Badge>Administrator</Badge>}
                            </span>
                        }
                        description={`${user.email} · Joined ${new Date(user.createdAt).toLocaleDateString()}${user.lastActiveAt ? ` · Last active ${new Date(user.lastActiveAt).toLocaleDateString()}` : ""}`}
                    >
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={busyId !== null}
                            onClick={() => setPending({ user, role: user.role === "admin" ? "member" : "admin" })}
                        >
                            {busyId === user.id && <Spinner />}
                            {user.role === "admin" ? "Remove administrator" : "Make administrator"}
                        </Button>
                    </SettingRow>
                ))}
            </SettingsGroup>
            <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{pending?.role === "admin" ? "Make administrator?" : "Remove administrator?"}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {pending?.role === "admin"
                                ? `${pending.user.name} will be able to manage users and update the runtime.`
                                : `${pending?.user.name} will lose access to user management and updates.`}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                const p = pending;
                                setPending(null);
                                if (p) void change(p.user, p.role);
                            }}
                        >
                            Confirm
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingsPage>
    );
}

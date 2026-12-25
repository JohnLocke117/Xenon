"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type PATMetadata = {
    token_id: string;
    name: string;
    created_at: string;
    expires_at: string;
    revoked_at: string | null;
};

const day = 24 * 60 * 60 * 1000;
const mutationHeaders = { "X-Xenon-PAT": "1" };

export function PATManager({
    tokens,
    now,
}: {
    tokens: PATMetadata[];
    now: number;
}) {
    const router = useRouter();
    const [updating, startTransition] = useTransition();
    const [busy, setBusy] = useState(false);
    const [token, setToken] = useState("");
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");

    async function mutate(path: string, init: RequestInit) {
        setBusy(true);
        setError("");
        setMessage("");
        try {
            const response = await fetch(path, init);
            if (response.status === 401) {
                router.replace("/login?expired=1");
                return;
            }
            if (response.status === 422) {
                setError("Enter a token name and a valid expiration.");
                return;
            }
            if (!response.ok) {
                setError("Could not update personal access tokens. Try again.");
                return;
            }
            if (response.status === 201) {
                const result: { token: string } = await response.json();
                setToken(result.token);
            } else {
                setMessage("Token revoked.");
            }
            startTransition(() => router.refresh());
        } catch {
            setError("Could not update personal access tokens. Try again.");
        } finally {
            setBusy(false);
        }
    }

    function create(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const days = Number(data.get("days"));
        const expiresAt = new Date(
            Math.floor(Date.now() / day) * day + days * day
        );
        void mutate("/api/pats", {
            method: "POST",
            headers: { ...mutationHeaders, "Content-Type": "application/json" },
            body: JSON.stringify({
                name: data.get("name"),
                expires_at: expiresAt.toISOString(),
            }),
        });
    }

    async function copy() {
        try {
            await navigator.clipboard.writeText(token);
            setMessage("Token copied.");
        } catch {
            setMessage("Select and copy the token from the field.");
        }
    }

    return (
        <>
            <form
                onSubmit={create}
                className="flex flex-col items-start gap-3 md:flex-row md:items-end"
            >
                <label className="w-full min-w-0 space-y-2 text-sm font-medium md:flex-1">
                    <span>Token name</span>{" "}
                    <Input name="name" required maxLength={255} />
                </label>{" "}
                <label className="w-full space-y-2 text-sm font-medium md:w-32 md:shrink-0">
                    <span>Expiration</span>{" "}
                    <select
                        name="days"
                        defaultValue="30"
                        className="h-10 w-full rounded-control border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                    >
                        <option value="7">7 days</option>
                        <option value="30">30 days</option>
                        <option value="90">90 days</option>
                    </select>
                </label>{" "}
                <Button
                    className="shrink-0"
                    disabled={busy || updating || !!token}
                >
                    Create token
                </Button>
            </form>
            {token && (
                <section
                    aria-label="New token"
                    className="mt-5 space-y-3 rounded-surface border p-4 text-sm"
                >
                    <p>Copy your token now. You can view it only once.</p>
                    <Input
                        aria-label="New personal access token"
                        readOnly
                        value={token}
                        onFocus={(event) => event.currentTarget.select()}
                    />
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() => void copy()}
                    >
                        Copy token
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                            setToken("");
                            setMessage("");
                        }}
                    >
                        Done
                    </Button>
                </section>
            )}
            {error && (
                <p role="alert" className="mt-3 text-sm text-red-300">
                    {error}
                </p>
            )}
            {message && (
                <p role="status" className="mt-3 text-sm text-muted-foreground">
                    {message}
                </p>
            )}
            {tokens.length === 0 ? (
                <p className="mt-5 text-sm text-muted-foreground">
                    You haven’t created any tokens yet.
                </p>
            ) : (
                <ul
                    aria-label="Personal access tokens"
                    className="mt-5 divide-y divide-border border-y"
                >
                    {tokens.map((entry) => (
                        <li
                            key={entry.token_id}
                            className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                        >
                            <div className="min-w-0 space-y-1">
                                <p className="font-medium wrap-anywhere">
                                    {entry.name}
                                </p>
                                <p className="text-muted-foreground">
                                    <span>
                                        {entry.revoked_at
                                            ? "Revoked"
                                            : Date.parse(entry.expires_at) <=
                                                now
                                              ? "Expired"
                                              : "Active"}
                                    </span>
                                    {" · Expires "}
                                    <time
                                        className="whitespace-nowrap"
                                        dateTime={entry.expires_at}
                                    >
                                        {entry.expires_at.slice(0, 10)}
                                    </time>
                                    {" UTC"}
                                </p>
                            </div>
                            {!entry.revoked_at && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    aria-label={`Revoke ${entry.name}`}
                                    disabled={busy || updating}
                                    onClick={() =>
                                        void mutate(
                                            `/api/pats/${entry.token_id}`,
                                            {
                                                method: "DELETE",
                                                headers: mutationHeaders,
                                            }
                                        )
                                    }
                                >
                                    Revoke
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}

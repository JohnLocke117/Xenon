"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
    Button,
    TextField,
    Select,
    Dialog,
    Status,
} from "@johnlocke117/compass-ui";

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
    const tokenField = useRef<HTMLInputElement>(null);
    const submitter = useRef<HTMLButtonElement>(null);
    function dismissToken() {
        setToken("");
        setMessage("");
        requestAnimationFrame(() => submitter.current?.focus());
    }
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
                <div className="w-full min-w-0 flex-1">
                    <TextField
                        label="Token name"
                        name="name"
                        required
                        maxLength={255}
                    />
                </div>
                <Select
                    name="days"
                    label="Expiration"
                    defaultValue="30"
                    options={["7", "30", "90"].map((value) => ({
                        value,
                        label: value + " days",
                    }))}
                />
                <Button
                    ref={submitter}
                    type="submit"
                    className="shrink-0"
                    disabled={busy || updating || !!token}
                >
                    Create token
                </Button>
            </form>
            {token && (
                <Dialog.Root
                    open
                    onOpenChange={(open) => {
                        if (!open) dismissToken();
                    }}
                >
                    <Dialog.Content
                        className="x-dialog token-reveal"
                        confirmation
                        heading="Copy your token"
                        description="Keep it somewhere safe. You won’t see it again."
                        initialFocusRef={tokenField}
                    >
                        <TextField
                            ref={tokenField}
                            label="New personal access token"
                            readOnly
                            value={token}
                            onFocus={(event) => event.currentTarget.select()}
                        />
                        {message && <p role="status">{message}</p>}
                        <div className="mt-auto flex flex-wrap justify-end gap-3">
                            <Button
                                appearance="secondary"
                                onClick={() => void copy()}
                            >
                                Copy token
                            </Button>
                            <Button onClick={dismissToken}>Done</Button>
                        </div>
                    </Dialog.Content>
                </Dialog.Root>
            )}
            {error && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                    {error}
                </p>
            )}
            {message && !token && (
                <p role="status" className="mt-3 text-sm text-muted-foreground">
                    {message}
                </p>
            )}
            <h2 className="mt-14 font-editorial text-[28px]">Your tokens</h2>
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
                                    <Status
                                        tone={
                                            entry.revoked_at
                                                ? "neutral"
                                                : Date.parse(
                                                        entry.expires_at
                                                    ) <= now
                                                  ? "warning"
                                                  : "success"
                                        }
                                    >
                                        {entry.revoked_at
                                            ? "Revoked"
                                            : Date.parse(entry.expires_at) <=
                                                now
                                              ? "Expired"
                                              : "Active"}
                                    </Status>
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
                                    appearance="secondary"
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

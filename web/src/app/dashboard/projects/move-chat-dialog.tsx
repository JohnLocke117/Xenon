"use client";

import { Button, Dialog } from "@johnlocke117/compass-ui";
import { useEffect, useRef, useState } from "react";
import type { SavedChat } from "@/lib/chat-client";
import { listProjects, type ProjectSummary } from "@/lib/project-client";

export function MoveChatDialog({
    chat,
    opener,
    busy,
    error,
    onMove,
    onClose,
}: {
    chat: SavedChat;
    opener: HTMLButtonElement;
    busy: boolean;
    error: string;
    onMove: (projectId: string | null) => void;
    onClose: () => void;
}) {
    const select = useRef<HTMLSelectElement>(null);
    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [destination, setDestination] = useState("");
    const [loading, setLoading] = useState(true);
    const [problem, setProblem] = useState("");
    const current = chat.project_id ?? "personal";

    useEffect(() => {
        const request = new AbortController();
        void listProjects(undefined, request.signal)
            .then((page) => {
                setProjects(page.items);
                setCursor(page.next_cursor);
            })
            .catch(() => {
                if (!request.signal.aborted)
                    setProblem("Projects could not be loaded.");
            })
            .finally(() => {
                if (!request.signal.aborted) setLoading(false);
            });
        return () => {
            request.abort();
            queueMicrotask(() => {
                if (opener.isConnected) opener.focus();
            });
        };
    }, [opener]);

    async function more() {
        if (!cursor) return;
        setLoading(true);
        setProblem("");
        try {
            const page = await listProjects(cursor);
            setProjects((items) => [...items, ...page.items]);
            setCursor(page.next_cursor);
        } catch {
            setProblem("More projects could not be loaded.");
        } finally {
            setLoading(false);
        }
    }

    const canMove = !!destination && destination !== current && !busy;
    return (
        <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
            <Dialog.Content
                className="x-dialog chat-confirmation"
                heading="Move conversation"
                dismissLabel="Close move conversation dialog"
                initialFocusRef={select}
            >
                <form
                    className="space-y-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (canMove)
                            onMove(
                                destination === "personal" ? null : destination
                            );
                    }}
                >
                    <label className="grid gap-2 text-sm">
                        Destination
                        <select
                            ref={select}
                            className="w-full rounded-control border bg-background p-2.5 text-foreground"
                            value={destination}
                            disabled={busy}
                            onChange={(event) =>
                                setDestination(event.target.value)
                            }
                        >
                            <option value="" disabled>
                                Choose a destination
                            </option>
                            <option
                                value="personal"
                                disabled={current === "personal"}
                            >
                                Personal workspace
                            </option>
                            {projects.map((project) => (
                                <option
                                    key={project.id}
                                    value={project.id}
                                    disabled={current === project.id}
                                >
                                    {project.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    {loading && <p role="status">Loading projects…</p>}
                    {cursor && (
                        <Button
                            type="button"
                            appearance="quiet"
                            disabled={busy || loading}
                            onClick={() => void more()}
                        >
                            More projects
                        </Button>
                    )}
                    {(error || problem) && (
                        <p role="alert">{error || problem}</p>
                    )}
                    <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
                        <Button
                            type="button"
                            appearance="secondary"
                            disabled={busy}
                            onClick={onClose}
                        >
                            Cancel
                        </Button>
                        <Button type="submit" disabled={!canMove}>
                            Move conversation
                        </Button>
                    </div>
                </form>
            </Dialog.Content>
        </Dialog.Root>
    );
}

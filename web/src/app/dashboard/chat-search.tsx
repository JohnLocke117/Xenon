"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
    chatFetch,
    readSearchPage,
    readSearchPreview,
    type ChatHistory,
    type SavedChat,
    type SearchHit,
} from "@/lib/chat-client";

type Preview = { hit: SearchHit; chat: SavedChat; history: ChatHistory };

export function ChatSearch({
    onOpen,
    onClose,
    reportError,
}: {
    onOpen: (id: string, continued?: boolean) => void;
    onClose: () => void;
    reportError: (error: unknown) => string;
}) {
    const [query, setQuery] = useState("");
    const [archived, setArchived] = useState(false);
    const [results, setResults] = useState<ReturnType<
        typeof readSearchPage
    > | null>(null);
    const [submitted, setSubmitted] = useState("");
    const [preview, setPreview] = useState<Preview | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const request = useRef<AbortController | null>(null);
    const match = useRef<HTMLLIElement>(null);
    const previewHeader = useRef<HTMLHeadingElement>(null);
    const resultsHeading = useRef<HTMLHeadingElement>(null);

    useEffect(() => () => request.current?.abort(), []);

    useEffect(() => {
        if (!preview) return;
        const destination = match.current ?? previewHeader.current;
        destination?.focus({ preventScroll: true });
        destination?.scrollIntoView?.({ block: "nearest" });
    }, [preview]);

    async function perform(action: (signal: AbortSignal) => Promise<void>) {
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setNotice("");
        try {
            await action(controller.signal);
        } catch (error: unknown) {
            if (!controller.signal.aborted) setNotice(reportError(error));
        } finally {
            if (!controller.signal.aborted) setBusy(false);
        }
    }

    function search(value: string, includeArchived: boolean, cursor?: string) {
        const term = value.trim();
        if (!term) return;
        if (!cursor) {
            setSubmitted(term);
            setResults(null);
        }
        void perform(async (signal) => {
            const params = new URLSearchParams({
                q: term,
                include_archived: String(includeArchived),
            });
            if (cursor) params.set("cursor", cursor);
            const response = await chatFetch("/search?" + params, { signal });
            const page = readSearchPage(await response.json());
            if (signal.aborted) return;
            setResults((current) => ({
                ...page,
                items: cursor
                    ? [...(current?.items ?? []), ...page.items]
                    : page.items,
            }));
        });
    }

    function open(hit: SearchHit) {
        if (!hit.message_id) {
            onOpen(hit.chat_id);
            return;
        }
        void perform(async (signal) => {
            const response = await chatFetch(
                "/" +
                    hit.chat_id +
                    "/search-preview?" +
                    new URLSearchParams({ message_id: hit.message_id ?? "" }),
                { signal }
            );
            const page = readSearchPreview(await response.json());
            if (!signal.aborted) setPreview({ hit, ...page });
        });
    }

    function pagePreview(cursor: string) {
        if (!preview?.hit.message_id) return;
        const params = new URLSearchParams({
            cursor,
            message_id: preview.hit.message_id,
        });
        void perform(async (signal) => {
            const response = await chatFetch(
                "/" + preview.hit.chat_id + "/search-preview?" + params,
                { signal }
            );
            const page = readSearchPreview(await response.json());
            if (!signal.aborted)
                setPreview({ ...preview, history: page.history });
        });
    }

    function continuePreview() {
        if (!preview?.history.leaf_id) return;
        void perform(async (signal) => {
            await chatFetch("/" + preview.hit.chat_id + "/search-preview", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                signal,
                body: JSON.stringify({
                    match_id: preview.hit.message_id,
                    leaf_id: preview.history.leaf_id,
                    expected_leaf_id: preview.chat.leaf_id,
                }),
            });
            if (!signal.aborted) onOpen(preview.hit.chat_id, true);
        });
    }

    return (
        <section aria-label="Conversation search" className="min-w-0 space-y-5">
            <div hidden={!!preview}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h1
                        className="text-xl font-semibold"
                        tabIndex={-1}
                        ref={resultsHeading}
                    >
                        Search conversations
                    </h1>
                    <Button size="sm" variant="ghost" onClick={onClose}>
                        Close search
                    </Button>
                </div>
                <form
                    className="mt-3 space-y-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        search(query, archived);
                    }}
                >
                    <label className="sr-only" htmlFor="conversation-search">
                        Search titles and messages
                    </label>
                    <div className="flex gap-2">
                        <input
                            type="search"
                            id="conversation-search"
                            className="min-w-0 flex-1 rounded-md border bg-card px-3 py-2"
                            placeholder="Search titles and messages"
                            value={query}
                            maxLength={200}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        <Button disabled={!query.trim() || busy}>Search</Button>
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                        <input
                            type="checkbox"
                            checked={archived}
                            onChange={(event) => {
                                setArchived(event.target.checked);
                                if (submitted)
                                    search(submitted, event.target.checked);
                            }}
                        />
                        Include archived
                    </label>
                </form>
                {results &&
                    (results.items.length > 0 ? (
                        <ul
                            className="mt-4 space-y-2"
                            aria-label="Search results"
                        >
                            {results.items.map((hit) => (
                                <li key={hit.message_id ?? hit.chat_id}>
                                    <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => open(hit)}
                                        className="w-full rounded-lg border bg-card p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                                    >
                                        <span className="block font-semibold wrap-anywhere">
                                            {hit.title}
                                        </span>
                                        <span className="block text-xs text-muted-foreground">
                                            {hit.message_id
                                                ? "Message"
                                                : "Title"}
                                            {hit.archived ? " · Archived" : ""}
                                        </span>
                                        <span className="block text-sm wrap-anywhere">
                                            {hit.snippet}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="mt-4 text-sm text-muted-foreground">
                            No conversations matched.
                        </p>
                    ))}
                {results?.next_cursor && (
                    <Button
                        size="sm"
                        variant="outline"
                        className="mt-3"
                        disabled={busy}
                        onClick={() =>
                            search(
                                submitted,
                                archived,
                                results.next_cursor ?? undefined
                            )
                        }
                    >
                        More results
                    </Button>
                )}
            </div>
            {preview && (
                <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                                request.current?.abort();
                                setBusy(false);
                                setNotice("");
                                setPreview(null);
                                requestAnimationFrame(() =>
                                    resultsHeading.current?.focus()
                                );
                            }}
                        >
                            Back to results
                        </Button>
                        <Button
                            size="sm"
                            disabled={busy}
                            onClick={continuePreview}
                        >
                            Continue on this branch
                        </Button>
                    </div>
                    <div className="border-b pb-3">
                        <h1
                            ref={previewHeader}
                            tabIndex={-1}
                            className="text-xl font-semibold wrap-anywhere"
                        >
                            {preview.chat.title}
                        </h1>
                        <p className="text-sm text-muted-foreground">
                            Read-only branch preview
                            {preview.chat.archived_at ? " · Archived" : ""}
                        </p>
                    </div>
                    {preview.history.next_cursor && (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                                pagePreview(preview.history.next_cursor ?? "")
                            }
                        >
                            Older messages
                        </Button>
                    )}
                    <ol className="space-y-3" aria-label="Preview messages">
                        {preview.history.items.map((message) => {
                            const matched =
                                message.id === preview.hit.message_id;
                            return (
                                <li
                                    key={message.id}
                                    tabIndex={matched ? -1 : undefined}
                                    ref={matched ? match : undefined}
                                    className={
                                        matched
                                            ? "rounded-lg border border-primary bg-card p-3"
                                            : "rounded-lg border bg-card p-3"
                                    }
                                >
                                    <p className="text-sm font-semibold">
                                        {message.role === "user"
                                            ? "You"
                                            : "Assistant"}
                                        {matched ? " · Search match" : ""}
                                    </p>
                                    {message.content.map((part, index) => (
                                        <p
                                            key={index}
                                            className="whitespace-pre-wrap text-sm wrap-anywhere"
                                        >
                                            {part.text}
                                        </p>
                                    ))}
                                </li>
                            );
                        })}
                    </ol>
                    {preview.history.newer_cursor && (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                                pagePreview(preview.history.newer_cursor ?? "")
                            }
                        >
                            Newer messages
                        </Button>
                    )}
                </div>
            )}
            {busy && (
                <p role="status" className="text-sm text-muted-foreground">
                    Loading…
                </p>
            )}
            {notice && (
                <p role="alert" className="text-sm text-destructive">
                    {notice}
                </p>
            )}
        </section>
    );
}

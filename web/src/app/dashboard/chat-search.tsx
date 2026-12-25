"use client";

import { MessageSquare, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
    chatFetch,
    readChatList,
    readSearchPage,
    readSearchPreview,
    type ChatHistory,
    type SavedChat,
    type SearchHit,
} from "@/lib/chat-client";

const SEARCH_DEBOUNCE_MS = 250;

type SearchPage = ReturnType<typeof readSearchPage>;
type ResultView = SearchPage & { term: string; archived: boolean };
type RecentChats = {
    items: SavedChat[];
    cursor: string | null;
    loading: boolean;
    error: string;
    onMore: () => void;
    onRetry: () => void;
};

function asResult(chat: SavedChat): SearchHit {
    return {
        chat_id: chat.id,
        message_id: null,
        title: chat.title,
        snippet: "",
        archived: chat.archived_at !== null,
    };
}

type Preview = { hit: SearchHit; chat: SavedChat; history: ChatHistory };

export function ChatSearch({
    recent,
    onOpen,
    onClose,
    reportError,
}: {
    recent: RecentChats;
    onOpen: (id: string, continued?: boolean) => void;
    onClose: () => void;
    reportError: (error: unknown) => string;
}) {
    const [query, setQuery] = useState("");
    const [archived, setArchived] = useState(false);
    const [results, setResults] = useState<ResultView | null>(null);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const request = useRef<AbortController | null>(null);
    const searchTimer = useRef<number | undefined>(undefined);
    const match = useRef<HTMLLIElement>(null);
    const previewHeader = useRef<HTMLHeadingElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const resultsScroller = useRef<HTMLDivElement>(null);
    const resultScope = results
        ? JSON.stringify([results.term, results.archived])
        : "recent";
    const items = results?.items ?? recent.items.map(asResult);
    const loadingResults = busy || (!results && recent.loading);
    const listNotice = notice || (!results ? recent.error : "");
    const nextCursor = results ? results.next_cursor : recent.cursor;
    const term = query.trim();
    const viewMatchesFilter = results
        ? results.term === term && results.archived === archived
        : !term && !archived;

    useLayoutEffect(() => {
        if (resultsScroller.current) resultsScroller.current.scrollTop = 0;
    }, [resultScope]);

    useEffect(() => {
        const overlay = dialog.current;
        overlay?.showModal();
        searchInput.current?.focus();
        return () => {
            window.clearTimeout(searchTimer.current);
            request.current?.abort();
            request.current = null;
            overlay?.close();
        };
    }, []);

    function dismiss() {
        dialog.current?.close();
        onClose();
    }

    function openConversation(id: string, continued?: boolean) {
        dialog.current?.close();
        onOpen(id, continued);
    }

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
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    }

    function search(term: string, archivedOnly: boolean, cursor?: string) {
        if (!term && !archivedOnly) {
            request.current?.abort();
            request.current = null;
            setBusy(false);
            setNotice("");
            setResults(null);
            return;
        }

        void perform(async (signal) => {
            const params = new URLSearchParams({
                archive: archivedOnly ? "archived" : "active",
            });
            if (term) {
                params.set("q", term);
                params.set("prefix", "true");
            }
            if (cursor) params.set("cursor", cursor);
            const response = await chatFetch(
                (term ? "/search?" : "?") + params,
                { signal }
            );
            const data = await response.json();
            const list = term ? null : readChatList(data);
            const page = list
                ? { ...list, items: list.items.map(asResult) }
                : readSearchPage(data);
            if (signal.aborted) return;
            setResults((current) => ({
                term,
                archived: archivedOnly,
                next_cursor:
                    page.next_cursor === cursor ? null : page.next_cursor,
                items:
                    cursor && current
                        ? [...current.items, ...page.items]
                        : page.items,
            }));
        });
    }

    function changeQuery(value: string) {
        setQuery(value);
        const nextTerm = value.trim();
        if (nextTerm === term) return;

        window.clearTimeout(searchTimer.current);
        request.current?.abort();
        request.current = null;
        if (!nextTerm) {
            search("", archived);
            return;
        }

        setBusy(true);
        setNotice("");
        searchTimer.current = window.setTimeout(
            () => search(nextTerm, archived),
            SEARCH_DEBOUNCE_MS
        );
    }

    function loadMore() {
        if (
            !nextCursor ||
            !viewMatchesFilter ||
            loadingResults ||
            request.current
        )
            return;
        if (results) search(results.term, results.archived, nextCursor);
        else recent.onMore();
    }

    function open(hit: SearchHit) {
        if (!hit.message_id) {
            openConversation(hit.chat_id);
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
            if (!signal.aborted) openConversation(preview.hit.chat_id, true);
        });
    }

    return (
        <dialog
            ref={dialog}
            aria-labelledby="chat-search-heading"
            className="fixed m-auto h-[23.5rem] max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-panel border bg-background text-foreground shadow-xl backdrop:bg-primary/35"
            onCancel={(event) => {
                event.preventDefault();
                dismiss();
            }}
            onClick={(event) => {
                if (event.target === event.currentTarget) dismiss();
            }}
        >
            <div className="flex h-full min-w-0 flex-col gap-3 p-4">
                <div className="flex shrink-0 items-center justify-between gap-2">
                    <h2 id="chat-search-heading" className="font-semibold">
                        Search conversations
                    </h2>
                    <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-9 rounded-full"
                        aria-label="Close search"
                        onClick={dismiss}
                    >
                        <X size={17} aria-hidden="true" />
                    </Button>
                </div>
                <div
                    hidden={!!preview}
                    className="flex min-h-0 flex-1 flex-col gap-3 [&[hidden]]:hidden"
                >
                    <div className="flex shrink-0 items-center gap-2 sm:gap-3">
                        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full border bg-card ps-3 pe-1 focus-within:outline-2 focus-within:outline-ring">
                            <Search
                                size={16}
                                aria-hidden="true"
                                className="shrink-0 text-muted-foreground"
                            />
                            <input
                                ref={searchInput}
                                type="search"
                                aria-label="Search titles and messages"
                                className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm [&::-webkit-search-cancel-button]:appearance-none"
                                placeholder="Search titles and messages"
                                value={query}
                                maxLength={200}
                                onChange={(event) =>
                                    changeQuery(event.target.value)
                                }
                            />
                            {query && (
                                <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="size-9 rounded-full text-black"
                                    aria-label="Clear search"
                                    onClick={() => {
                                        changeQuery("");
                                        searchInput.current?.focus();
                                    }}
                                >
                                    <X size={16} aria-hidden="true" />
                                </Button>
                            )}
                        </div>
                        <label className="flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-full border px-3 text-sm font-medium hover:bg-accent has-checked:bg-card">
                            <input
                                type="checkbox"
                                className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                checked={archived}
                                onChange={(event) => {
                                    window.clearTimeout(searchTimer.current);
                                    setArchived(event.target.checked);
                                    search(term, event.target.checked);
                                }}
                            />
                            Archived Chats
                        </label>
                    </div>
                    <div
                        ref={resultsScroller}
                        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
                        aria-busy={loadingResults}
                        onScroll={(event) => {
                            const node = event.currentTarget;
                            if (
                                !listNotice &&
                                node.scrollHeight -
                                    node.scrollTop -
                                    node.clientHeight <
                                    88
                            )
                                loadMore();
                        }}
                    >
                        <div
                            key={resultScope}
                            className="motion-safe:animate-in motion-safe:fade-in-70 motion-safe:duration-200"
                        >
                            {items.length > 0 ? (
                                <ul
                                    className="space-y-1 motion-safe:transition-opacity data-[loading=true]:opacity-70"
                                    data-loading={loadingResults}
                                    aria-label={
                                        results?.term
                                            ? "Search results"
                                            : results?.archived
                                              ? "Archived conversations"
                                              : "Recent conversations"
                                    }
                                >
                                    {items.map((hit) => (
                                        <li key={hit.message_id ?? hit.chat_id}>
                                            <Button
                                                type="button"
                                                variant="selection"
                                                disabled={busy}
                                                onClick={() => open(hit)}
                                                className="h-11 w-full justify-start gap-3 bg-card px-3 text-left focus-visible:outline-offset-[-2px] disabled:opacity-100"
                                            >
                                                <MessageSquare
                                                    size={16}
                                                    aria-hidden="true"
                                                    className="shrink-0 text-muted-foreground"
                                                />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate">
                                                        {hit.title}
                                                    </span>
                                                    {hit.snippet &&
                                                        hit.snippet !==
                                                            hit.title && (
                                                            <span className="block truncate text-xs font-normal text-muted-foreground">
                                                                {hit.snippet}
                                                            </span>
                                                        )}
                                                </span>
                                                {(hit.message_id ||
                                                    hit.archived) && (
                                                    <span className="shrink-0 text-xs font-normal text-muted-foreground">
                                                        {hit.archived
                                                            ? "Archived"
                                                            : "Message"}
                                                    </span>
                                                )}
                                            </Button>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                !loadingResults &&
                                !listNotice && (
                                    <p className="px-3 py-2 text-sm text-muted-foreground">
                                        {results?.term
                                            ? "No conversations matched."
                                            : results?.archived
                                              ? "No archived conversations yet."
                                              : "No saved conversations yet."}
                                    </p>
                                )
                            )}
                            {loadingResults && (
                                <p
                                    role="status"
                                    className={
                                        items.length
                                            ? "sr-only"
                                            : "px-3 py-2 text-sm text-muted-foreground"
                                    }
                                >
                                    Loading conversations…
                                </p>
                            )}
                            {listNotice && (
                                <p
                                    role="alert"
                                    className="px-3 py-2 text-sm text-destructive"
                                >
                                    {listNotice}
                                </p>
                            )}
                            {nextCursor && viewMatchesFilter && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="mt-1"
                                    disabled={loadingResults}
                                    onClick={loadMore}
                                >
                                    {listNotice
                                        ? "Retry loading more"
                                        : results?.term
                                          ? "More results"
                                          : "More conversations"}
                                </Button>
                            )}
                            {listNotice && !viewMatchesFilter && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => search(term, archived)}
                                >
                                    Retry loading conversations
                                </Button>
                            )}
                            {listNotice &&
                                !nextCursor &&
                                viewMatchesFilter &&
                                !results && (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        onClick={recent.onRetry}
                                    >
                                        Retry loading conversations
                                    </Button>
                                )}
                        </div>
                    </div>
                </div>
                {preview && (
                    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-1">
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
                                        searchInput.current?.focus()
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
                            <h3
                                ref={previewHeader}
                                tabIndex={-1}
                                className="text-xl font-semibold wrap-anywhere"
                            >
                                {preview.chat.title}
                            </h3>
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
                                    pagePreview(
                                        preview.history.next_cursor ?? ""
                                    )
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
                                    pagePreview(
                                        preview.history.newer_cursor ?? ""
                                    )
                                }
                            >
                                Newer messages
                            </Button>
                        )}
                        {busy && (
                            <p
                                role="status"
                                className="text-sm text-muted-foreground"
                            >
                                Loading…
                            </p>
                        )}
                        {notice && (
                            <p
                                role="alert"
                                className="text-sm text-destructive"
                            >
                                {notice}
                            </p>
                        )}
                    </div>
                )}
            </div>
        </dialog>
    );
}

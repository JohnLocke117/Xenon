"use client";

import { MessageMarkdown } from "./message-markdown";
import { ChevronLeft, ChevronRight, CircleAlert, Search } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
    Button,
    Dialog,
    SearchInput,
    Tabs,
    EmptyState,
} from "@johnlocke117/compass-ui";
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
    const previewScroller = useRef<HTMLDivElement>(null);
    const previewHeader = useRef<HTMLHeadingElement>(null);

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
    }, [resultScope, listNotice]);

    useEffect(() => {
        return () => {
            window.clearTimeout(searchTimer.current);
            request.current?.abort();
            request.current = null;
        };
    }, []);

    function dismiss() {
        onClose();
    }

    function openConversation(id: string, continued?: boolean) {
        onOpen(id, continued);
    }

    useEffect(() => {
        if (!preview) return;
        const destination = match.current ?? previewHeader.current;
        destination?.focus({ preventScroll: true });
        const scroller = previewScroller.current;
        if (scroller && destination) {
            const target = destination.getBoundingClientRect();
            const viewport = scroller.getBoundingClientRect();
            if (
                target.top < viewport.top ||
                target.top > viewport.bottom - 64
            ) {
                destination.scrollIntoView?.({ block: "start" });
            }
        }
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

    const failedQuery = !!listNotice && !viewMatchesFilter;
    const resultPanel = failedQuery ? (
        <EmptyState
            role="alert"
            icon={<CircleAlert className="text-destructive" />}
            layout="centered"
            heading="Couldn’t load results"
            action={
                <Button
                    appearance="secondary"
                    onClick={() => search(term, archived)}
                >
                    Retry
                </Button>
            }
        >
            Your search is still here. Try loading the results again.
        </EmptyState>
    ) : (
        <div
            ref={resultsScroller}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
            aria-busy={loadingResults}
            onScroll={(event) => {
                const node = event.currentTarget;
                if (
                    !listNotice &&
                    node.scrollHeight - node.scrollTop - node.clientHeight < 88
                )
                    loadMore();
            }}
        >
            <div
                key={resultScope}
                className="flex min-h-full flex-col gap-4 py-3"
            >
                {items.length > 0 ? (
                    <>
                        <p className="text-sm font-medium text-muted-foreground">
                            {results?.term
                                ? "Matching conversations"
                                : results?.archived
                                  ? "Archived conversations"
                                  : "Recent conversations"}
                        </p>
                        <ul
                            className="divide-y border-b motion-safe:transition-opacity data-[loading=true]:opacity-70"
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
                                        appearance="quiet"
                                        disabled={busy}
                                        onClick={() => open(hit)}
                                        className="search-result"
                                    >
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate">
                                                {hit.title}
                                            </span>
                                            {hit.snippet &&
                                                hit.snippet !== hit.title && (
                                                    <span className="mt-2 block truncate text-xs font-normal text-muted-foreground">
                                                        {hit.snippet}
                                                    </span>
                                                )}
                                        </span>
                                        {hit.archived && (
                                            <span className="sr-only">
                                                Archived
                                            </span>
                                        )}
                                        <ChevronRight
                                            size={16}
                                            aria-hidden
                                            className="shrink-0 text-muted-foreground"
                                        />
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    </>
                ) : (
                    !loadingResults &&
                    !listNotice && (
                        <EmptyState
                            className="my-auto"
                            icon={<Search />}
                            layout="centered"
                            action={
                                results?.term ? (
                                    <Button
                                        appearance="secondary"
                                        onClick={() => {
                                            changeQuery("");
                                            searchInput.current?.focus();
                                        }}
                                    >
                                        Clear query
                                    </Button>
                                ) : undefined
                            }
                            heading={
                                results?.term
                                    ? "No conversations found"
                                    : results?.archived
                                      ? "No archived conversations yet."
                                      : "No saved conversations yet."
                            }
                        >
                            {results?.term &&
                                "Try a different search or check your archived conversations."}
                        </EmptyState>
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
                        appearance="secondary"
                        className="mt-auto self-start"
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
                {listNotice && !nextCursor && viewMatchesFilter && !results && (
                    <Button
                        type="button"
                        size="sm"
                        appearance="quiet"
                        onClick={recent.onRetry}
                    >
                        Retry loading conversations
                    </Button>
                )}
            </div>
        </div>
    );
    return (
        <Dialog.Root
            open
            onOpenChange={(v) => {
                if (!v) dismiss();
            }}
        >
            <Dialog.Content
                heading={
                    preview ? "Conversation preview" : "Search conversations"
                }
                className={
                    preview
                        ? "x-dialog search-dialog preview-dialog"
                        : "x-dialog search-dialog"
                }
                dismissLabel="Close search"
                initialFocusRef={searchInput}
            >
                <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
                    <div
                        hidden={!!preview}
                        className="flex min-h-0 flex-1 flex-col gap-3 [&[hidden]]:hidden"
                    >
                        <div className="flex shrink-0 flex-col gap-3">
                            <div className="min-w-0 flex-1">
                                <SearchInput
                                    label="Search"
                                    ref={searchInput}
                                    clearLabel="Clear search"
                                    placeholder={
                                        archived
                                            ? "Search archived chats"
                                            : "Search chat titles and messages"
                                    }
                                    value={query}
                                    maxLength={200}
                                    onChange={(event) =>
                                        changeQuery(event.target.value)
                                    }
                                />
                            </div>
                        </div>
                        <Tabs
                            className="search-tabs flex min-h-0 flex-1 flex-col"
                            label="Conversation scope"
                            value={archived ? "archive" : "recent"}
                            onValueChange={(value) => {
                                window.clearTimeout(searchTimer.current);
                                setArchived(value === "archive");
                                search(term, value === "archive");
                            }}
                            items={[
                                {
                                    value: "recent",
                                    label: "Active",
                                    panel: resultPanel,
                                },
                                {
                                    value: "archive",
                                    label: "Archived",
                                    panel: resultPanel,
                                },
                            ]}
                        />
                    </div>
                    {preview && (
                        <div
                            ref={previewScroller}
                            className="min-h-0 flex-1 scroll-pt-16 space-y-6 overflow-y-auto overscroll-contain pe-2"
                        >
                            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-[var(--compass-color-bg-raised)] py-2">
                                <Button
                                    appearance="quiet"
                                    leadingIcon={<ChevronLeft />}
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
                            </div>
                            <div className="border-b pb-6">
                                <div className="flex items-start justify-between gap-3">
                                    <h3
                                        ref={previewHeader}
                                        tabIndex={-1}
                                        className="mb-3 font-editorial text-[32px] leading-10 wrap-anywhere"
                                    >
                                        {preview.chat.title}
                                    </h3>
                                    <span className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs">
                                        Read only
                                    </span>
                                </div>
                                <p className="text-sm text-muted-foreground">
                                    Your current branch stays selected until you
                                    choose to continue here.
                                    {preview.chat.archived_at
                                        ? " · Archived"
                                        : ""}
                                </p>
                            </div>
                            {preview.history.next_cursor && (
                                <Button
                                    size="sm"
                                    appearance="secondary"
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
                            <ol
                                className="space-y-8"
                                aria-label="Preview messages"
                            >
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
                                                    ? "rounded-control bg-[var(--compass-color-accent-surface)] p-3"
                                                    : "py-3"
                                            }
                                        >
                                            <p className="mb-3 text-sm font-semibold text-muted-foreground">
                                                {message.role === "user"
                                                    ? "You"
                                                    : "Xenon"}
                                                {matched
                                                    ? " · Search match"
                                                    : ""}
                                            </p>
                                            {message.content.map(
                                                (part, index) =>
                                                    part.type === "markdown" ? (
                                                        <MessageMarkdown
                                                            key={index}
                                                            text={part.text}
                                                        />
                                                    ) : (
                                                        <p
                                                            key={index}
                                                            className="whitespace-pre-wrap text-sm wrap-anywhere"
                                                        >
                                                            {part.text}
                                                        </p>
                                                    )
                                            )}
                                        </li>
                                    );
                                })}
                            </ol>
                            {preview.history.newer_cursor && (
                                <Button
                                    size="sm"
                                    appearance="secondary"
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
                    {preview && (
                        <footer className="flex shrink-0 justify-end border-t pt-5">
                            <Button disabled={busy} onClick={continuePreview}>
                                Continue on this branch
                            </Button>
                        </footer>
                    )}
                </div>
            </Dialog.Content>
        </Dialog.Root>
    );
}

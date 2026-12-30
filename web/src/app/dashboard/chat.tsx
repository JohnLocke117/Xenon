"use client";
import { Button, Skeleton } from "@johnlocke117/compass-ui";

import { Plus, Search, CircleAlert, Folder } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import {
    chatFetch,
    ChatHttpError,
    readChat,
    readChatList,
    type SavedChat,
} from "@/lib/chat-client";
import { cn } from "@/lib/utils";
import {
    useDesktopWorkspace,
    workspaceActionClassName,
    workspaceClassName,
    workspaceLabelClassName,
    workspacePanelClassName,
    WorkspaceNavigationButton,
    WorkspaceSidebar,
} from "./workspace-sidebar";
import { ChatSearch } from "./chat-search";
import { ChatActionDialog, ChatRow, type ChatAction } from "./chat-management";
import { useDiscardDraft } from "./drafts";
import { Conversation } from "./conversation";
import { MoveChatDialog } from "./projects/move-chat-dialog";
import { projectHref } from "@/lib/project-client";

async function fetchList(signal: AbortSignal, next?: string) {
    const query = new URLSearchParams({ archive: "active" });
    if (next) query.set("cursor", next);
    const response = await chatFetch("?" + query, { signal });
    return readChatList(await response.json());
}

export function Chat({
    initialChatId,
    profileName = "Account",
}: {
    initialChatId: string | null;
    profileName?: string;
}) {
    const router = useRouter();
    const discardDraft = useDiscardDraft();
    const desktop = useDesktopWorkspace();
    const [historyExpanded, setHistoryExpanded] = useState(true);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [selection, setSelection] = useState<{
        id: string | null;
        chat: SavedChat | null;
    }>({
        id: initialChatId,
        chat: null,
    });
    const { id: selected, chat: currentChat } = selection;
    const selectionId = useRef(initialChatId);
    const [conversationBusy, setConversationBusy] = useState<{
        id: string | null;
        pathBusy: boolean;
        switching: boolean;
    } | null>(null);
    const [actionDialog, setActionDialog] = useState<{
        opener: HTMLButtonElement;
        action: Exclude<ChatAction, "archive">;
        chat: SavedChat;
    } | null>(null);
    const [managing, setManaging] = useState<string | null>(null);
    const [managementError, setManagementError] = useState("");
    const managementRequest = useRef(false);
    const [searching, setSearching] = useState(false);
    const [conversationKey, setConversationKey] = useState(0);
    const [chats, setChats] = useState<SavedChat[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [notice, setNotice] = useState("");
    const [pageNotice, setPageNotice] = useState("");
    const [createNotice, setCreateNotice] = useState("");
    const [creating, setCreating] = useState(false);
    const creatingRequest = useRef(false);
    const [loaded, setLoaded] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const listing = useRef<AbortController | null>(null);
    const searchTrigger = useRef<HTMLButtonElement>(null);
    const drawerTrigger = useRef<HTMLButtonElement>(null);
    const historyScroller = useRef<HTMLDivElement>(null);
    const historyEnd = useRef<HTMLDivElement>(null);
    const historyScrollTop = useRef(0);
    const expanded = !desktop || historyExpanded;
    const historyVisible = desktop ? historyExpanded : drawerOpen;
    // A selected chat opened from search may be archived or outside the loaded pages.
    const sidebarChats =
        currentChat && !chats.some((item) => item.id === currentChat.id)
            ? [currentChat, ...chats]
            : chats;

    const receiveChat = useCallback((chat: SavedChat) => {
        setSelection((current) => {
            if (
                current.id !== chat.id ||
                (current.chat && current.chat.revision > chat.revision)
            )
                return current;
            return { id: chat.id, chat };
        });
    }, []);

    const receiveBusy = useCallback(
        (id: string | null, pathBusy: boolean, switching: boolean) => {
            setConversationBusy({ id, pathBusy, switching });
        },
        []
    );

    const reportError = useCallback(
        (error: unknown) => {
            if (error instanceof ChatHttpError && error.status === 401)
                router.replace("/login?expired=1");
            return error instanceof Error
                ? error.message
                : "Chat is unavailable.";
        },
        [router]
    );

    const refresh = useCallback(
        (next?: string) => {
            listing.current?.abort();
            const request = new AbortController();
            listing.current = request;
            return fetchList(request.signal, next)
                .then((page) => {
                    if (request.signal.aborted) return;
                    setChats((items) =>
                        next
                            ? [
                                  ...items,
                                  ...page.items.filter(
                                      (item) =>
                                          !items.some(
                                              (old) => old.id === item.id
                                          )
                                  ),
                              ]
                            : page.items
                    );
                    setCursor(
                        page.next_cursor === next ? null : page.next_cursor
                    );
                    setLoaded(true);
                    if (!next) {
                        setNotice("");
                        setPageNotice("");
                    }
                })
                .catch((error: unknown) => {
                    if (request.signal.aborted) return;
                    const message = reportError(error);
                    if (next) setPageNotice(message);
                    else setNotice(message);
                })
                .finally(() => {
                    if (listing.current !== request) return;
                    listing.current = null;
                    setLoadingMore(false);
                });
        },
        [reportError, setLoaded, setNotice]
    );

    useEffect(() => {
        void refresh();
        return () => listing.current?.abort();
    }, [refresh]);

    useEffect(() => {
        const scroller = historyScroller.current;
        if (historyVisible && scroller) {
            scroller.scrollTop = historyScrollTop.current;
        }
    }, [desktop, historyVisible]);

    const loadMore = useCallback(() => {
        if (!cursor || listing.current) return;
        setLoadingMore(true);
        setPageNotice("");
        void refresh(cursor);
    }, [cursor, refresh]);

    useEffect(() => {
        const root = historyScroller.current;
        const end = historyEnd.current;
        if (
            searching ||
            !historyVisible ||
            !root ||
            !end ||
            !cursor ||
            notice ||
            pageNotice ||
            loadingMore ||
            typeof IntersectionObserver === "undefined"
        )
            return;

        let observing = true;
        const observer = new IntersectionObserver(
            (entries) => {
                if (
                    observing &&
                    entries.some((entry) => entry.isIntersecting)
                ) {
                    loadMore();
                }
            },
            { root, rootMargin: "0px 0px 96px 0px" }
        );
        observer.observe(end);
        return () => {
            observing = false;
            observer.disconnect();
        };
    }, [
        cursor,
        desktop,
        historyVisible,
        loadingMore,
        notice,
        pageNotice,
        loadMore,
        searching,
    ]);

    function select(id: string | null, created?: SavedChat) {
        // Promoting the fresh composer to a saved chat keeps its first send mounted.
        if (selectionId.current !== id && !created)
            setConversationKey((key) => key + 1);
        selectionId.current = id;
        setSelection((current) =>
            created
                ? { id, chat: created }
                : current.id === id
                  ? current
                  : { id, chat: null }
        );
        setSearching(false);
        setDrawerOpen(false);
        setCreateNotice("");
        const url = new URL(window.location.href);
        if (id) url.searchParams.set("chat", id);
        else url.searchParams.delete("chat");
        window.history.replaceState(null, "", url);
    }

    async function requestChat(signal?: AbortSignal) {
        if (creatingRequest.current)
            throw new Error("A conversation is already being created.");
        creatingRequest.current = true;
        setCreating(true);
        try {
            const response = await chatFetch("", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
                signal,
            });
            return readChat(await response.json());
        } finally {
            creatingRequest.current = false;
            setCreating(false);
        }
    }

    async function create() {
        setCreateNotice("");
        try {
            const chat = await requestChat();
            select(chat.id);
            void refresh();
        } catch (error: unknown) {
            setCreateNotice(reportError(error));
        }
    }

    function acceptMetadata(updated: SavedChat) {
        receiveChat(updated);
        setChats((items) =>
            updated.archived_at
                ? items.filter((item) => item.id !== updated.id)
                : items.map((item) => (item.id === updated.id ? updated : item))
        );
    }

    async function changeChat(
        chat: SavedChat,
        fields:
            | { title: string }
            | { archived: boolean }
            | { project_id: string | null }
            | null
    ) {
        if (managementRequest.current) return;
        managementRequest.current = true;
        setManaging(chat.id);
        setManagementError("");
        try {
            if (fields) {
                const response = await chatFetch("/" + chat.id, {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json",
                        "If-Match": '"' + chat.revision + '"',
                    },
                    body: JSON.stringify(fields),
                });
                acceptMetadata(readChat(await response.json()));
            } else {
                await chatFetch("/" + chat.id, { method: "DELETE" });
                discardDraft(chat.id);
                if (selectionId.current === chat.id) select(null);
                setChats((items) =>
                    items.filter((item) => item.id !== chat.id)
                );
            }
            setActionDialog(null);
            void refresh();
        } catch (error: unknown) {
            setManagementError(reportError(error));
            if (error instanceof ChatHttpError && error.status === 412) {
                try {
                    const response = await chatFetch("/" + chat.id);
                    const latest = readChat(await response.json());
                    acceptMetadata(latest);
                    setActionDialog((dialog) =>
                        dialog?.chat.id === latest.id
                            ? { ...dialog, chat: latest }
                            : dialog
                    );
                } catch (loadError: unknown) {
                    setManagementError(reportError(loadError));
                }
                void refresh();
            }
        } finally {
            managementRequest.current = false;
            setManaging(null);
        }
    }

    function manageChat(
        chat: SavedChat,
        action: ChatAction,
        opener: HTMLButtonElement
    ) {
        setManagementError("");
        if (action === "archive")
            void changeChat(chat, { archived: !chat.archived_at });
        else setActionDialog({ action, chat, opener });
    }

    function dismissChatAction() {
        setActionDialog(null);
        setManagementError("");
    }

    const actionStyle = workspaceActionClassName;
    const labelStyle = workspaceLabelClassName(expanded);
    const sidebar = (
        <WorkspaceSidebar
            desktop={desktop}
            expanded={expanded}
            drawerOpen={drawerOpen}
            onToggle={() => setHistoryExpanded((open) => !open)}
            onClose={() => setDrawerOpen(false)}
            controls="saved-conversations"
            profileName={profileName}
            destination="settings"
        >
            <div className="grid shrink-0 gap-0.5 px-2.5 pt-1 pb-3">
                <button
                    type="button"
                    className={actionStyle}
                    aria-label={creating ? "Creating chat…" : "New chat"}
                    title={expanded ? undefined : "New chat"}
                    disabled={creating}
                    onClick={() => void create()}
                >
                    <span className="grid size-11 shrink-0 place-items-center">
                        <Plus size={18} aria-hidden="true" />
                    </span>
                    <span className={labelStyle}>
                        {creating ? "Creating chat…" : "New chat"}
                    </span>
                </button>
                <button
                    ref={searchTrigger}
                    type="button"
                    className={cn(actionStyle, searching && "bg-card")}

                    aria-label="Search conversations"
                    aria-haspopup="dialog"
                    title={expanded ? undefined : "Search conversations"}
                    onClick={() => {
                        setSearching(true);
                        setDrawerOpen(false);
                    }}
                >
                    <span className="grid size-11 shrink-0 place-items-center">
                        <Search size={17} aria-hidden="true" />
                    </span>
                    <span className={labelStyle}>Search</span>
                </button>
                <Link
                    href="/dashboard/projects"
                    className={actionStyle}
                    aria-label="Projects"
                    title={expanded ? undefined : "Projects"}
                >
                    <span className="grid size-11 shrink-0 place-items-center">
                        <Folder size={17} aria-hidden="true" />
                    </span>
                    <span className={labelStyle}>Projects</span>
                </Link>
            </div>
            <section
                id="saved-conversations"
                aria-labelledby="saved-conversations-heading"
                aria-hidden={!expanded || undefined}
                inert={!expanded}
                className={cn(
                    "flex min-h-0 flex-1 flex-col pt-5 motion-safe:transition-opacity motion-safe:duration-150",
                    expanded
                        ? "opacity-100 motion-safe:delay-75"
                        : "pointer-events-none opacity-0"
                )}
            >
                <h2
                    id="saved-conversations-heading"
                    className="mb-3.5 truncate px-[22px] text-sm font-semibold text-muted-foreground"
                >
                    Recents
                </h2>
                <div
                    ref={historyScroller}
                    className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-2.5 pb-3"
                    onScroll={(event) => {
                        if (historyVisible)
                            historyScrollTop.current =
                                event.currentTarget.scrollTop;
                    }}
                >
                    {notice ? (
                        <div className="space-y-5 px-3 pt-3">
                            <strong className="flex items-center gap-2 text-sm font-medium text-destructive">
                                <CircleAlert size={16} aria-hidden /> History
                                unavailable
                            </strong>
                            <p
                                role="alert"
                                className="text-sm text-muted-foreground"
                            >
                                {notice}
                            </p>
                            <Button
                                appearance="secondary"
                                onClick={() => {
                                    setNotice("");
                                    setLoaded(false);
                                    void refresh();
                                }}
                            >
                                Try again
                            </Button>
                        </div>
                    ) : !loaded ? (
                        <p
                            role="status"
                            className="px-2 text-sm text-muted-foreground"
                        >
                            <span className="sr-only">
                                Loading conversations…
                            </span>
                            {[76, 94, 54, 83, 72, 87].map((width) => (
                                <Skeleton
                                    key={width}
                                    style={{ width: width + "%" }}
                                    className="my-6 block"
                                />
                            ))}
                        </p>
                    ) : (
                        sidebarChats.length === 0 && (
                            <p className="px-2 text-sm text-muted-foreground">
                                No saved conversations yet.
                            </p>
                        )
                    )}
                    {sidebarChats.length > 0 && (
                        <ul className="space-y-2">
                            {sidebarChats.map((item) => {
                                const active = item.id === selected;
                                const chat =
                                    active &&
                                    currentChat &&
                                    currentChat.revision >= item.revision
                                        ? currentChat
                                        : item;
                                const busy =
                                    active && conversationBusy?.id === item.id
                                        ? conversationBusy
                                        : null;
                                return (
                                    <ChatRow
                                        key={item.id}
                                        chat={chat}
                                        selected={active}
                                        renameDisabled={
                                            !!managing || !!busy?.switching
                                        }
                                        mutationDisabled={
                                            !!managing || !!busy?.pathBusy
                                        }
                                        onSelect={() => select(item.id)}
                                        onAction={(action, opener) =>
                                            manageChat(chat, action, opener)
                                        }
                                    />
                                );
                            })}
                        </ul>
                    )}
                    {pageNotice && (
                        <p
                            role="alert"
                            className="px-3 pt-2 text-sm text-destructive"
                        >
                            {pageNotice}
                        </p>
                    )}
                    {cursor && !notice && (
                        <>
                            <Button
                                type="button"
                                className="mt-2"
                                appearance="quiet"
                                size="sm"
                                disabled={loadingMore}
                                onClick={loadMore}
                            >
                                {loadingMore
                                    ? "Loading more chats…"
                                    : pageNotice
                                      ? "Retry loading more chats"
                                      : "More chats"}
                            </Button>
                            <div
                                ref={historyEnd}
                                aria-hidden="true"
                                className="h-px"
                            />
                        </>
                    )}
                </div>
            </section>
        </WorkspaceSidebar>
    );

    return (
        <main className={workspaceClassName}>
            {sidebar}
            <div className={workspacePanelClassName}>
                {!desktop && (
                    <WorkspaceNavigationButton
                        ref={drawerTrigger}
                        open={drawerOpen}
                        onOpen={() => setDrawerOpen(true)}
                    />
                )}
                {(createNotice || (!actionDialog && managementError)) && (
                    <p
                        role="alert"
                        className="shrink-0 border-b py-2 pe-4 ps-14 text-sm text-destructive md:ps-4"
                    >
                        {createNotice || managementError}
                    </p>
                )}
                {currentChat?.project_id && (
                    <div className="shrink-0 border-b px-4 py-2 ps-14 text-sm md:ps-4">
                        <Link
                            className="inline-flex items-center gap-2 text-muted-foreground hover:underline"
                            href={projectHref(currentChat.project_id)}
                        >
                            <Folder size={16} aria-hidden="true" /> View project
                        </Link>
                    </div>
                )}
                <div className="min-h-0 flex-1">
                    <Conversation
                        onAction={manageChat}
                        key={conversationKey}
                        chatId={selected}
                        chat={currentChat}
                        onChatChange={receiveChat}
                        onBusyChange={receiveBusy}
                        managing={managing !== null && managing === selected}
                        onChanged={() => void refresh()}
                        createChat={requestChat}
                        onChatCreated={(chat) => {
                            select(chat.id, chat);
                            void refresh();
                        }}
                        creating={creating}
                        reportError={reportError}
                    />
                </div>
            </div>
            {actionDialog?.action === "move" ? (
                <MoveChatDialog
                    key={actionDialog.chat.id}
                    chat={actionDialog.chat}
                    opener={actionDialog.opener}
                    busy={managing !== null}
                    error={managementError}
                    onMove={(projectId) =>
                        void changeChat(actionDialog.chat, {
                            project_id: projectId,
                        })
                    }
                    onClose={dismissChatAction}
                />
            ) : (
                actionDialog && (
                    <ChatActionDialog
                        opener={actionDialog.opener}
                        key={actionDialog.action + actionDialog.chat.id}
                        action={actionDialog.action}
                        chat={actionDialog.chat}
                        busy={managing !== null}
                        error={managementError}
                        onConfirm={(title) =>
                            void changeChat(
                                actionDialog.chat,
                                actionDialog.action === "rename"
                                    ? { title }
                                    : null
                            )
                        }
                        onClose={dismissChatAction}
                    />
                )
            )}
            {searching && (
                <ChatSearch
                    recent={{
                        items: chats,
                        cursor,
                        loading: (!loaded && !notice) || loadingMore,
                        error: notice || pageNotice,
                        onMore: loadMore,
                        onRetry: () => {
                            setNotice("");
                            setLoaded(false);
                            void refresh();
                        },
                    }}
                    onOpen={(id, continued) => {
                        if (continued) setConversationKey((key) => key + 1);
                        select(id);
                    }}
                    onClose={() => {
                        setSearching(false);
                        const trigger = desktop ? searchTrigger : drawerTrigger;
                        requestAnimationFrame(() => trigger.current?.focus());
                    }}
                    reportError={reportError}
                />
            )}
        </main>
    );
}

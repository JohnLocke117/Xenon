"use client";

import { PanelLeft, Plus, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import {
    useCallback,
    useEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { XenonIcon } from "@/components/xenon-icon";
import { Drawer } from "@/components/ui/drawer";
import {
    chatFetch,
    ChatHttpError,
    readChat,
    readChatList,
    type SavedChat,
} from "@/lib/chat-client";
import { cn } from "@/lib/utils";
import { SidebarAccount } from "./sidebar-account";
import { ChatSearch } from "./chat-search";
import { ChatActionDialog, ChatRow, type ChatAction } from "./chat-management";
import { Conversation } from "./conversation";

async function fetchList(signal: AbortSignal, next?: string) {
    const query = new URLSearchParams({ archive: "active" });
    if (next) query.set("cursor", next);
    const response = await chatFetch("?" + query, { signal });
    return readChatList(await response.json());
}

// Keep the transcript mounted when history moves into the mobile drawer.
const desktopQuery = "(min-width: 48rem)";
function subscribeToLayout(change: () => void) {
    const media = window.matchMedia?.(desktopQuery);
    media?.addEventListener("change", change);
    return () => media?.removeEventListener("change", change);
}
function isDesktopLayout() {
    return window.matchMedia?.(desktopQuery).matches ?? true;
}
const initialDesktopLayout = () => true;

export function Chat({
    initialChatId,
    profileName = "Account",
}: {
    initialChatId: string | null;
    profileName?: string;
}) {
    const router = useRouter();
    const desktop = useSyncExternalStore(
        subscribeToLayout,
        isDesktopLayout,
        initialDesktopLayout
    );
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
        action: "rename" | "delete";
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
        fields: { title: string } | { archived: boolean } | null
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

    function manageChat(chat: SavedChat, action: ChatAction) {
        setManagementError("");
        if (action === "archive")
            void changeChat(chat, { archived: !chat.archived_at });
        else setActionDialog({ action, chat });
    }

    const actionStyle =
        "relative h-11 w-full justify-start gap-0 overflow-hidden p-0";
    const labelStyle = cn(
        "min-w-0 truncate pe-2 motion-safe:transition-opacity",
        expanded ? "opacity-100 motion-safe:delay-75" : "opacity-0"
    );
    const sidebar = (
        <nav aria-label="Workspace" className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 items-center justify-between border-b px-[9px] py-2">
                {desktop ? (
                    <Button
                        type="button"
                        variant="ghost"
                        className={cn("group", actionStyle)}
                        aria-label={
                            expanded ? "Collapse sidebar" : "Expand sidebar"
                        }
                        title={expanded ? "Collapse sidebar" : "Expand sidebar"}
                        aria-expanded={expanded}
                        aria-controls="saved-conversations"
                        onClick={() => setHistoryExpanded((open) => !open)}
                    >
                        <span className="relative grid size-11 shrink-0 place-items-center">
                            <XenonIcon
                                size={24}
                                className={cn(
                                    "motion-safe:transition-opacity",
                                    !expanded &&
                                        "group-hover:opacity-0 group-focus-visible:opacity-0"
                                )}
                            />
                            <PanelLeft
                                size={19}
                                aria-hidden="true"
                                className={cn(
                                    "absolute opacity-0 motion-safe:transition-opacity",
                                    !expanded &&
                                        "group-hover:opacity-100 group-focus-visible:opacity-100"
                                )}
                            />
                        </span>
                        <span
                            className={cn(
                                labelStyle,
                                "text-base font-semibold tracking-tight"
                            )}
                        >
                            Xenon
                        </span>
                        <PanelLeft
                            size={17}
                            aria-hidden="true"
                            className={cn(
                                "ms-auto me-3 shrink-0 opacity-0 motion-safe:transition-opacity",
                                expanded &&
                                    "group-hover:opacity-100 group-focus-visible:opacity-100"
                            )}
                        />
                    </Button>
                ) : (
                    <>
                        <span className="flex items-center gap-2.5 ps-3 text-base font-semibold tracking-tight">
                            <XenonIcon size={24} /> Xenon
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="Close navigation"
                            onClick={() => setDrawerOpen(false)}
                        >
                            <X size={18} aria-hidden="true" />
                        </Button>
                    </>
                )}
            </div>
            <div className="grid shrink-0 gap-1 px-[9px] py-3">
                <Button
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
                </Button>
                <Button
                    ref={searchTrigger}
                    type="button"
                    className={cn(actionStyle, searching && "bg-card")}
                    variant="ghost"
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
                    <span className={labelStyle}>Search conversations</span>
                </Button>
            </div>
            <section
                id="saved-conversations"
                aria-labelledby="saved-conversations-heading"
                aria-hidden={!expanded || undefined}
                inert={!expanded}
                className={cn(
                    "flex min-h-0 flex-1 flex-col border-t pt-3 motion-safe:transition-opacity motion-safe:duration-150",
                    expanded
                        ? "opacity-100 motion-safe:delay-75"
                        : "pointer-events-none opacity-0"
                )}
            >
                <h2
                    id="saved-conversations-heading"
                    className="mb-2 truncate px-6 text-xs font-semibold text-muted-foreground"
                >
                    Conversations
                </h2>
                <div
                    ref={historyScroller}
                    className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-3"
                    onScroll={(event) => {
                        if (historyVisible)
                            historyScrollTop.current =
                                event.currentTarget.scrollTop;
                    }}
                >
                    {notice ? (
                        <div className="space-y-1">
                            <p
                                role="alert"
                                className="text-sm text-destructive"
                            >
                                {notice}
                            </p>
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                    setNotice("");
                                    setLoaded(false);
                                    void refresh();
                                }}
                            >
                                Refresh conversations
                            </Button>
                        </div>
                    ) : !loaded ? (
                        <p
                            role="status"
                            className="px-2 text-sm text-muted-foreground"
                        >
                            Loading conversations…
                        </p>
                    ) : (
                        sidebarChats.length === 0 && (
                            <p className="px-2 text-sm text-muted-foreground">
                                No saved conversations yet.
                            </p>
                        )
                    )}
                    {sidebarChats.length > 0 && (
                        <ul className="space-y-1">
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
                                        onAction={(action) =>
                                            manageChat(chat, action)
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
                                variant="ghost"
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
            <SidebarAccount expanded={expanded} profileName={profileName} />
        </nav>
    );

    return (
        <main className="chat-workspace flex h-dvh min-w-0 bg-background text-foreground md:gap-3 md:p-3">
            {desktop ? (
                <aside
                    className={cn(
                        "hidden min-h-0 shrink-0 border border-card bg-muted md:block motion-safe:transition-[width,border-radius] motion-safe:duration-200 motion-safe:ease-out",
                        expanded
                            ? "w-64 rounded-panel lg:w-72"
                            : "w-16 rounded-surface"
                    )}
                >
                    {sidebar}
                </aside>
            ) : (
                <Drawer
                    id="workspace-drawer"
                    label="Workspace navigation"
                    open={drawerOpen}
                    onClose={() => setDrawerOpen(false)}
                    className="bg-muted"
                >
                    {sidebar}
                </Drawer>
            )}
            <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-card md:rounded-panel md:border">
                {!desktop && (
                    <Button
                        ref={drawerTrigger}
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Open navigation"
                        aria-expanded={drawerOpen}
                        aria-controls="workspace-drawer"
                        className="absolute start-2 top-1 z-10"
                        onClick={() => setDrawerOpen(true)}
                    >
                        <PanelLeft size={19} aria-hidden="true" />
                    </Button>
                )}
                {(createNotice || (!actionDialog && managementError)) && (
                    <p
                        role="alert"
                        className="shrink-0 border-b py-2 pe-4 ps-14 text-sm text-destructive md:ps-4"
                    >
                        {createNotice || managementError}
                    </p>
                )}
                <div className="min-h-0 flex-1">
                    <Conversation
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
            {actionDialog && (
                <ChatActionDialog
                    key={actionDialog.action + actionDialog.chat.id}
                    action={actionDialog.action}
                    chat={actionDialog.chat}
                    busy={managing !== null}
                    error={managementError}
                    onConfirm={(title) =>
                        void changeChat(
                            actionDialog.chat,
                            actionDialog.action === "rename" ? { title } : null
                        )
                    }
                    onClose={() => {
                        setActionDialog(null);
                        setManagementError("");
                    }}
                />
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
                        (desktop
                            ? searchTrigger
                            : drawerTrigger
                        ).current?.focus();
                    }}
                    reportError={reportError}
                />
            )}
        </main>
    );
}

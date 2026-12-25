"use client";

import {
    Archive,
    LogOut,
    MessageSquare,
    PanelLeft,
    Plus,
    Search,
    Settings2,
    X,
} from "lucide-react";
import Link from "next/link";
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
import { ChatSearch } from "./chat-search";
import { Conversation } from "./conversation";

async function fetchList(
    archived: boolean,
    signal: AbortSignal,
    next?: string
) {
    const query = new URLSearchParams({
        archive: archived ? "archived" : "active",
    });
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

export function Chat({ initialChatId }: { initialChatId: string | null }) {
    const router = useRouter();
    const desktop = useSyncExternalStore(
        subscribeToLayout,
        isDesktopLayout,
        initialDesktopLayout
    );
    const [historyExpanded, setHistoryExpanded] = useState(true);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [selected, setSelected] = useState(initialChatId);
    const [searching, setSearching] = useState(false);
    const [pathRevision, setPathRevision] = useState(0);
    const [chats, setChats] = useState<SavedChat[]>([]);
    const [archived, setArchived] = useState(false);
    const [cursor, setCursor] = useState<string | null>(null);
    const [notice, setNotice] = useState("");
    const [creating, setCreating] = useState(false);
    const [loadedArchive, setLoadedArchive] = useState<boolean | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const listing = useRef<AbortController | null>(null);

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
            return fetchList(archived, request.signal, next)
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
                    setCursor(page.next_cursor);
                    setLoadedArchive(archived);
                })
                .catch((error: unknown) => {
                    if (!request.signal.aborted) setNotice(reportError(error));
                });
        },
        [archived, reportError]
    );

    useEffect(() => {
        void refresh();
        return () => listing.current?.abort();
    }, [refresh]);

    function select(id: string | null) {
        setSelected(id);
        setSearching(false);
        setDrawerOpen(false);
        setNotice("");
        const url = new URL(window.location.href);
        if (id) url.searchParams.set("chat", id);
        else url.searchParams.delete("chat");
        window.history.replaceState(null, "", url);
    }

    async function create() {
        setNotice("");
        setCreating(true);
        try {
            const response = await chatFetch("", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
            });
            const chat = readChat(await response.json());
            select(chat.id);
            if (archived) setArchived(false);
            else void refresh();
        } catch (error: unknown) {
            setNotice(reportError(error));
        } finally {
            setCreating(false);
        }
    }

    const sidebar = (
        <>
            <div className="flex h-16 shrink-0 items-center justify-between gap-3 px-4">
                <span className="flex items-center gap-2 text-[1.1rem] font-semibold tracking-tight">
                    {!desktop && <XenonIcon size={22} />}
                    Xenon
                </span>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={
                        desktop ? "Collapse sidebar" : "Close navigation"
                    }
                    onClick={() => {
                        if (desktop) {
                            document.getElementById("history-toggle")?.focus();
                            setHistoryExpanded(false);
                        } else {
                            setDrawerOpen(false);
                        }
                    }}
                >
                    {desktop ? (
                        <PanelLeft size={17} aria-hidden="true" />
                    ) : (
                        <X size={18} aria-hidden="true" />
                    )}
                </Button>
            </div>
            <div className="grid shrink-0 gap-2 px-4">
                <Button
                    className="justify-start rounded-full"
                    disabled={creating}
                    onClick={() => void create()}
                >
                    <Plus size={17} aria-hidden="true" />{" "}
                    {creating ? "Creating chat…" : "New chat"}
                </Button>
                <Button
                    className="justify-start rounded-full text-muted-foreground"
                    variant="outline"
                    onClick={() => {
                        setSearching(true);
                        setDrawerOpen(false);
                    }}
                >
                    <Search size={16} aria-hidden="true" /> Search conversations
                </Button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col pt-6">
                <div className="mb-2 flex items-center justify-between gap-2 px-4">
                    <h2 className="text-sm font-semibold">
                        {archived ? "Archive" : "Conversations"}
                    </h2>
                    <label
                        className="relative grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground hover:bg-accent has-checked:bg-accent has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring"
                        title="Archived chats"
                    >
                        <Archive size={16} aria-hidden="true" />
                        <input
                            className="sr-only"
                            type="checkbox"
                            aria-label="Archived chats"
                            checked={archived}
                            onChange={(event) => {
                                setArchived(event.target.checked);
                                setChats([]);
                                setCursor(null);
                                setLoadedArchive(null);
                                setNotice("");
                            }}
                        />
                    </label>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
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
                                    void refresh();
                                }}
                            >
                                Refresh conversations
                            </Button>
                        </div>
                    ) : loadedArchive !== archived ? (
                        <p
                            role="status"
                            className="px-2 text-sm text-muted-foreground"
                        >
                            Loading conversations…
                        </p>
                    ) : (
                        chats.length === 0 && (
                            <p className="px-2 text-sm text-muted-foreground">
                                {archived
                                    ? "No archived conversations."
                                    : "No saved conversations yet."}
                            </p>
                        )
                    )}
                    {chats.length > 0 && (
                        <ul className="space-y-1">
                            {chats.map((item) => (
                                <li key={item.id}>
                                    <Button
                                        className="w-full justify-start"
                                        variant="selection"
                                        aria-current={
                                            item.id === selected
                                                ? "true"
                                                : undefined
                                        }
                                        onClick={() => select(item.id)}
                                    >
                                        <MessageSquare
                                            size={15}
                                            className="shrink-0 text-muted-foreground"
                                            aria-hidden="true"
                                        />
                                        <span className="truncate">
                                            {item.title}
                                        </span>
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {cursor && (
                        <Button
                            className="mt-2"
                            variant="ghost"
                            disabled={loadingMore}
                            onClick={() => {
                                setLoadingMore(true);
                                void refresh(cursor).finally(() =>
                                    setLoadingMore(false)
                                );
                            }}
                        >
                            {loadingMore ? "Loading more chats…" : "More chats"}
                        </Button>
                    )}
                </div>
            </div>
            {!desktop && (
                <nav
                    aria-label="Workspace"
                    className="grid shrink-0 gap-1 border-t p-3"
                >
                    <Button asChild variant="ghost" className="justify-start">
                        <Link href="/dashboard/settings">
                            <Settings2 size={17} aria-hidden="true" /> Settings
                        </Link>
                    </Button>
                    <Button
                        form="logout"
                        type="submit"
                        variant="ghost"
                        className="justify-start"
                    >
                        <LogOut size={17} aria-hidden="true" /> Log out
                    </Button>
                </nav>
            )}
        </>
    );

    return (
        <main className="chat-workspace flex h-dvh min-w-0 bg-background text-foreground md:p-3">
            <nav
                aria-label="Workspace"
                className="hidden w-14 shrink-0 flex-col items-center gap-2 py-3 md:flex"
            >
                <XenonIcon size={30} className="mb-5" />
                <Button
                    id="history-toggle"
                    type="button"
                    variant="selection"
                    size="icon"
                    title="Conversations"
                    aria-label={
                        historyExpanded
                            ? "Hide conversations"
                            : "Show conversations"
                    }
                    aria-expanded={historyExpanded}
                    aria-controls="saved-conversations"
                    onClick={() => setHistoryExpanded((open) => !open)}
                >
                    <MessageSquare size={19} aria-hidden="true" />
                </Button>
                <Button
                    asChild
                    variant="selection"
                    size="icon"
                    className="mt-auto"
                >
                    <Link
                        href="/dashboard/settings"
                        aria-label="Settings"
                        title="Settings"
                    >
                        <Settings2 size={19} aria-hidden="true" />
                    </Link>
                </Button>
                <Button
                    form="logout"
                    type="submit"
                    variant="selection"
                    size="icon"
                    aria-label="Log out"
                    title="Log out"
                >
                    <LogOut size={18} aria-hidden="true" />
                </Button>
            </nav>
            {desktop ? (
                <aside
                    id="saved-conversations"
                    aria-label="Saved conversations"
                    hidden={!historyExpanded}
                    className="hidden w-60 shrink-0 flex-col md:flex lg:w-64 [&[hidden]]:hidden"
                >
                    {sidebar}
                </aside>
            ) : (
                <Drawer
                    id="workspace-drawer"
                    label="Workspace navigation"
                    open={drawerOpen}
                    onClose={() => setDrawerOpen(false)}
                >
                    <aside
                        aria-label="Saved conversations"
                        className="flex h-full flex-col"
                    >
                        {sidebar}
                    </aside>
                </Drawer>
            )}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-card md:rounded-panel md:border">
                <header className="flex min-h-14 shrink-0 items-center gap-2 border-b px-3 sm:px-5">
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Open navigation"
                        aria-expanded={drawerOpen}
                        aria-controls="workspace-drawer"
                        className="md:hidden"
                        onClick={() => setDrawerOpen(true)}
                    >
                        <PanelLeft size={19} aria-hidden="true" />
                    </Button>
                    <span className="flex items-center gap-2 font-semibold md:hidden">
                        <XenonIcon size={20} />
                        Xenon
                    </span>
                    <span className="text-sm font-medium text-muted-foreground md:text-foreground">
                        Chat
                    </span>
                </header>
                {searching && (
                    <div className="min-h-0 flex-1 overflow-y-auto">
                        <div className="mx-auto max-w-3xl p-4 sm:p-8">
                            <ChatSearch
                                onOpen={(id, continued) => {
                                    if (continued)
                                        setPathRevision(
                                            (revision) => revision + 1
                                        );
                                    select(id);
                                }}
                                onClose={() => setSearching(false)}
                                reportError={reportError}
                            />
                        </div>
                    </div>
                )}
                <div hidden={searching} className="min-h-0 flex-1">
                    <Conversation
                        key={(selected ?? "none") + ":" + pathRevision}
                        chatId={selected}
                        onChanged={() => void refresh()}
                        onDeleted={() => {
                            select(null);
                            void refresh();
                        }}
                        onNewChat={() => void create()}
                        creating={creating}
                        reportError={reportError}
                    />
                </div>
            </div>
        </main>
    );
}

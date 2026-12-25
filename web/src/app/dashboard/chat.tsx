"use client";

import { Plus, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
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

export function Chat({ initialChatId }: { initialChatId: string | null }) {
    const router = useRouter();
    const [selected, setSelected] = useState(initialChatId);
    const [searching, setSearching] = useState(false);
    const [pathRevision, setPathRevision] = useState(0);
    const [chats, setChats] = useState<SavedChat[]>([]);
    const [archived, setArchived] = useState(false);
    const [cursor, setCursor] = useState<string | null>(null);
    const [notice, setNotice] = useState("");
    const [creating, setCreating] = useState(false);
    const [loading, setLoading] = useState(false);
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
        async (next?: string) => {
            listing.current?.abort();
            const request = new AbortController();
            listing.current = request;
            try {
                const page = await fetchList(archived, request.signal, next);
                if (request.signal.aborted) return;
                setChats((items) =>
                    next
                        ? [
                              ...items,
                              ...page.items.filter(
                                  (item) =>
                                      !items.some((old) => old.id === item.id)
                              ),
                          ]
                        : page.items
                );
                setCursor(page.next_cursor);
            } catch (error: unknown) {
                if (!request.signal.aborted) setNotice(reportError(error));
            } finally {
                if (!request.signal.aborted) setLoading(false);
            }
        },
        [archived, reportError]
    );

    useEffect(() => {
        const request = new AbortController();
        listing.current = request;
        void fetchList(archived, request.signal)
            .then((page) => {
                if (request.signal.aborted) return;
                setChats(page.items);
                setCursor(page.next_cursor);
            })
            .catch((error: unknown) => {
                if (!request.signal.aborted) setNotice(reportError(error));
            });
        return () => listing.current?.abort();
    }, [archived, reportError]);

    function select(id: string | null) {
        setSelected(id);
        setSearching(false);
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

    return (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
            <aside
                aria-label="Saved conversations"
                className="space-y-3 lg:border-r lg:pr-4"
            >
                <Button
                    className="w-full justify-start"
                    size="sm"
                    disabled={creating}
                    onClick={() => void create()}
                >
                    <Plus size={16} aria-hidden="true" /> New chat
                </Button>
                <Button
                    className="w-full justify-start"
                    variant="outline"
                    size="sm"
                    onClick={() => setSearching(true)}
                >
                    <Search size={16} aria-hidden="true" /> Search conversations
                </Button>
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <input
                        type="checkbox"
                        checked={archived}
                        onChange={(event) => {
                            setArchived(event.target.checked);
                            setChats([]);
                            setCursor(null);
                        }}
                    />
                    Archived chats
                </label>
                {notice && (
                    <p role="alert" className="text-sm text-destructive">
                        {notice}
                    </p>
                )}
                {chats.length > 0 && (
                    <ul className="max-h-48 space-y-1 overflow-y-auto lg:max-h-[70vh]">
                        {chats.map((item) => (
                            <li key={item.id}>
                                <Button
                                    className="w-full justify-start"
                                    size="sm"
                                    variant={
                                        item.id === selected
                                            ? "outline"
                                            : "ghost"
                                    }
                                    aria-current={
                                        item.id === selected
                                            ? "true"
                                            : undefined
                                    }
                                    onClick={() => select(item.id)}
                                >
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
                        variant="ghost"
                        size="sm"
                        disabled={loading}
                        onClick={() => {
                            setLoading(true);
                            void refresh(cursor);
                        }}
                    >
                        More chats
                    </Button>
                )}
            </aside>
            <div className="min-w-0">
                {searching && (
                    <ChatSearch
                        onOpen={(id, continued) => {
                            if (continued)
                                setPathRevision((revision) => revision + 1);
                            select(id);
                        }}
                        onClose={() => setSearching(false)}
                        reportError={reportError}
                    />
                )}
                <div hidden={searching}>
                    <Conversation
                        key={(selected ?? "none") + ":" + pathRevision}
                        chatId={selected}
                        onChanged={() => void refresh()}
                        onDeleted={() => {
                            select(null);
                            void refresh();
                        }}
                        reportError={reportError}
                    />
                </div>
            </div>
        </div>
    );
}

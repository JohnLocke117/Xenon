"use client";

import { createCodePlugin } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { ArrowUp, MessageSquare, Plus, Square } from "lucide-react";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type FormEvent,
} from "react";
import { Streamdown } from "streamdown";
import { Button } from "@/components/ui/button";
import { XenonIcon } from "@/components/xenon-icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ModelPicker } from "./active-llm";
import {
    chatFetch,
    ChatHttpError,
    isActive,
    readChat,
    readChatEvents,
    readHistory,
    readRun,
    type ChatHistory,
    type ChatMessage,
    type ChatRun,
    type SavedChat,
} from "@/lib/chat-client";

const markdownPlugins = {
    code: createCodePlugin({ themes: ["github-light", "github-light"] }),
    math: createMathPlugin({ singleDollarTextMath: true }),
};
const unsupportedMarkdownElements = ["img"];
const EMPTY_HISTORY: ChatHistory = {
    leaf_id: null,
    items: [],
    next_cursor: null,
};
const RUN_POLL_MS = 1500;

type Turn =
    | { operation: "send"; text: string }
    | { operation: "edit"; target: string; text: string }
    | { operation: "regenerate"; target: string };

type Submission = Turn & { key: string; leaf: string | null };

function submissionBody(submission: Submission) {
    const path = { expected_leaf_id: submission.leaf };
    if (submission.operation === "regenerate")
        return {
            ...path,
            operation: submission.operation,
            target_message_id: submission.target,
        };
    const content = [{ type: "text", text: submission.text }];
    return submission.operation === "edit"
        ? {
              ...path,
              content,
              operation: submission.operation,
              target_message_id: submission.target,
          }
        : { ...path, content };
}

function acceptTurn(
    history: ChatHistory,
    submission: Submission,
    run: ChatRun
): ChatHistory {
    const reply: ChatMessage = {
        id: run.output_message_id,
        role: "assistant",
        content: [],
        run,
    };
    if (submission.operation === "send") {
        const pendingId = "pending-" + submission.key;
        return {
            ...history,
            leaf_id: run.output_message_id,
            items: [
                ...history.items.map((message) =>
                    message.id === pendingId
                        ? { ...message, id: run.input_message_id }
                        : message
                ),
                reply,
            ],
        };
    }

    // A branch shares the visible prefix before its target. The server supplies fresh
    // version counts and pagination when the stream ends.
    const target = history.items.findIndex(
        (message) => message.id === submission.target
    );
    const prefix = target < 0 ? [] : history.items.slice(0, target);
    if (submission.operation === "edit") {
        prefix.push({
            id: run.input_message_id,
            role: "user",
            content: [{ type: "text", text: submission.text }],
            run: null,
        });
    }
    return {
        leaf_id: run.output_message_id,
        items: [...prefix, reply],
        next_cursor: null,
    };
}

function runNotice(run: ChatRun, hasText = true) {
    switch (run.status) {
        case "pending":
        case "running":
            return run.cancellation_requested
                ? "Stopping response…"
                : "Generating response…";
        case "cancelled":
            return "Response stopped.";
        case "interrupted":
            return "Response interrupted. Saved text is available.";
        case "failed":
            return run.problem?.detail ?? "The response failed.";
        case "completed":
            if (!hasText) return "The model returned an empty response.";
            if (run.finish_reason === "length")
                return "The response was truncated.";
            return "";
    }
}

function mergeHistory(current: ChatHistory, latest: ChatHistory): ChatHistory {
    // Matching the earliest fetched node establishes that its ancestors are unchanged.
    const first = latest.items[0];
    if (!first) return latest;
    const earlier = current.items.findIndex((item) => item.id === first.id);
    if (earlier <= 0) return latest;
    return {
        ...latest,
        items: [...current.items.slice(0, earlier), ...latest.items],
        next_cursor: current.next_cursor,
    };
}

async function fetchHistory(id: string, signal?: AbortSignal, leaf?: string) {
    const suffix = leaf ? "?leaf_id=" + encodeURIComponent(leaf) : "";
    const response = await chatFetch("/" + id + "/messages" + suffix, {
        signal,
    });
    return readHistory(await response.json());
}

async function readConversation(id: string, signal?: AbortSignal) {
    const [metadata, history] = await Promise.all([
        chatFetch("/" + id, { signal }),
        fetchHistory(id, signal),
    ]);
    return { chat: readChat(await metadata.json()), history };
}

type Props = {
    chatId: string | null;
    onChanged: () => void;
    onDeleted: () => void;
    onNewChat: () => void;
    creating: boolean;
    reportError: (error: unknown) => string;
};

export function Conversation({
    chatId,
    onChanged,
    onDeleted,
    onNewChat,
    creating,
    reportError,
}: Props) {
    const [chat, setChat] = useState<SavedChat | null>(null);
    const [history, setHistory] = useState<ChatHistory>(EMPTY_HISTORY);
    const [draft, setDraft] = useState("");
    const [notice, setNotice] = useState("");
    const [sending, setSending] = useState(false);
    const [loadingHistory, setLoadingHistory] = useState(false);
    const [saving, setSaving] = useState(false);
    const [switching, setSwitching] = useState(false);
    const [switchingModel, setSwitchingModel] = useState(false);
    const [messageEdit, setMessageEdit] = useState<{
        id: string;
        text: string;
    } | null>(null);
    const [editing, setEditing] = useState(false);
    const [title, setTitle] = useState("");
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [retry, setRetry] = useState<Submission | null>(null);
    const controller = useRef<AbortController | null>(null);
    const conversationArea = useRef<HTMLElement>(null);
    const versionFocus = useRef<string | null>(null);
    const transcript = useRef<HTMLDivElement>(null);
    const followTranscript = useRef(true);

    useLayoutEffect(() => {
        const area = transcript.current;
        if (area?.clientHeight && followTranscript.current)
            area.scrollTop = area.scrollHeight;
    }, [history.items]);

    const load = useCallback(
        async (id: string, signal?: AbortSignal, replacePath = false) => {
            const conversation = await readConversation(id, signal);
            if (!signal?.aborted) {
                setChat(conversation.chat);
                setHistory((current) =>
                    replacePath
                        ? conversation.history
                        : mergeHistory(current, conversation.history)
                );
            }
        },
        []
    );

    useEffect(() => {
        const version = versionFocus.current;
        if (!version) return;
        versionFocus.current = null;
        const target = document.getElementById("message-versions-" + version);
        (target ?? conversationArea.current)?.focus({ preventScroll: true });
    }, [history]);

    useEffect(() => {
        if (!chatId) return;
        const loadController = new AbortController();
        void readConversation(chatId, loadController.signal)
            .then((conversation) => {
                if (loadController.signal.aborted) return;
                setChat(conversation.chat);
                setHistory((current) =>
                    mergeHistory(current, conversation.history)
                );
            })
            .catch((error: unknown) => {
                if (!loadController.signal.aborted)
                    setNotice(reportError(error));
            });
        return () => {
            loadController.abort();
            controller.current?.abort();
        };
    }, [chatId, reportError]);

    const lastMessage = history.items.at(-1);
    const activeRun = lastMessage?.run ?? null;
    const activeRunId = isActive(activeRun) ? activeRun?.id : undefined;

    useEffect(() => {
        if (!chatId || !activeRunId || sending) return;
        const pollController = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        async function poll(id: string) {
            try {
                const latest = await fetchHistory(id, pollController.signal);
                if (pollController.signal.aborted) return;
                setHistory((current) => mergeHistory(current, latest));
                const run = latest.items.at(-1)?.run;
                if (isActive(run))
                    timer = setTimeout(() => void poll(id), RUN_POLL_MS);
                else setNotice("");
            } catch (error: unknown) {
                if (!pollController.signal.aborted) {
                    setNotice(reportError(error));
                    if (
                        !(error instanceof ChatHttpError) ||
                        error.status >= 500
                    )
                        timer = setTimeout(() => void poll(id), RUN_POLL_MS);
                }
            }
        }
        timer = setTimeout(() => void poll(chatId), RUN_POLL_MS);
        return () => {
            clearTimeout(timer);
            pollController.abort();
        };
    }, [activeRunId, chatId, reportError, sending]);

    function putRun(run: ChatRun) {
        setHistory((current) => ({
            ...current,
            items: current.items.map((message) =>
                message.id === run.output_message_id &&
                (isActive(message.run) || !isActive(run))
                    ? { ...message, run }
                    : message
            ),
        }));
    }

    async function send(submission: Submission) {
        if (!chatId || !chat || controller.current || activeRunId) return;
        const requestController = new AbortController();
        controller.current = requestController;
        setSending(true);
        setNotice("");
        setRetry(null);
        const optimisticId = "pending-" + submission.key;
        const branch = submission.operation !== "send";
        if (submission.operation === "send") {
            followTranscript.current = true;
            const authored: ChatMessage = {
                id: optimisticId,
                role: "user",
                content: [{ type: "text", text: submission.text }],
                run: null,
            };
            setHistory((current) => ({
                ...current,
                items: [...current.items, authored],
            }));
        }
        let accepted: ChatRun | null = null;
        let terminal: ChatRun | null = null;
        let receivedText = false;
        try {
            const response = await chatFetch("/" + chatId + "/runs", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Idempotency-Key": submission.key,
                },
                body: JSON.stringify(submissionBody(submission)),
                signal: requestController.signal,
            });
            if (
                response.headers
                    .get("content-type")
                    ?.includes("application/json")
            ) {
                accepted = readRun(await response.json());
                if (submission.operation === "send") setDraft("");
                if (submission.operation === "edit") setMessageEdit(null);
                await load(chatId, requestController.signal, branch);
                onChanged();
                return;
            }
            if (!response.body)
                throw new Error("The response stream was missing.");
            for await (const event of readChatEvents(response.body)) {
                if (event.type === "accepted") {
                    accepted = event.run;
                    const run = event.run;
                    if (submission.operation === "send") setDraft("");
                    if (submission.operation === "edit") setMessageEdit(null);
                    setHistory((current) =>
                        acceptTurn(current, submission, run)
                    );
                    onChanged();
                } else if (event.type === "delta" && accepted) {
                    const id = accepted.output_message_id;
                    receivedText ||= event.text.length > 0;
                    setHistory((current) => ({
                        ...current,
                        items: current.items.map((message) =>
                            message.id === id
                                ? {
                                      ...message,
                                      content: [
                                          {
                                              type: "markdown",
                                              text:
                                                  (message.content[0]?.text ??
                                                      "") + event.text,
                                          },
                                      ],
                                  }
                                : message
                        ),
                    }));
                } else if (event.type === "terminal") {
                    terminal = event.run;
                    putRun(event.run);
                    break;
                } else if (event.type === "error") {
                    throw new Error(event.detail);
                }
            }
            if (!terminal)
                throw new Error("The response connection ended early.");
            setNotice(runNotice(terminal, receivedText));
            await load(chatId, requestController.signal, branch);
        } catch (error: unknown) {
            if (requestController.signal.aborted) return;
            setNotice(reportError(error));
            if (!accepted) {
                setHistory((current) => ({
                    ...current,
                    items: current.items.filter(
                        (message) => message.id !== optimisticId
                    ),
                }));
                if (!(error instanceof ChatHttpError) || error.status >= 500) {
                    setRetry(submission);
                    return;
                }
            }
            if (
                !terminal &&
                (accepted ||
                    (error instanceof ChatHttpError && error.status === 409))
            ) {
                await load(chatId, requestController.signal, branch).catch(
                    (loadError: unknown) => {
                        if (!requestController.signal.aborted)
                            setNotice(reportError(loadError));
                    }
                );
            }
        } finally {
            controller.current = null;
            setSending(false);
        }
    }

    async function switchVersion(version: string) {
        if (!chatId || !history.leaf_id || controller.current || activeRunId)
            return;
        const request = new AbortController();
        controller.current = request;
        setSwitching(true);
        setNotice("");
        try {
            const response = await chatFetch("/" + chatId + "/selection", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    version_id: version,
                    expected_leaf_id: history.leaf_id,
                }),
                signal: request.signal,
            });
            const selected = readChat(await response.json());
            const path = await fetchHistory(
                chatId,
                request.signal,
                selected.leaf_id ?? undefined
            );
            if (request.signal.aborted) return;
            setChat(selected);
            versionFocus.current = version;
            setHistory(path);
            setMessageEdit(null);
            setRetry(null);
        } catch (error: unknown) {
            if (request.signal.aborted) return;
            setNotice(reportError(error));
            await load(chatId, request.signal).catch((loadError: unknown) => {
                if (!request.signal.aborted) setNotice(reportError(loadError));
            });
        } finally {
            controller.current = null;
            setSwitching(false);
        }
    }

    async function stop() {
        if (!chatId || !activeRun) return;
        try {
            const response = await chatFetch(
                "/" + chatId + "/runs/" + activeRun.id + "/cancellation",
                {
                    method: "PUT",
                }
            );
            const run = readRun(await response.json());
            if (isActive(run)) putRun(run);
            else if (!sending) await load(chatId);
        } catch (error: unknown) {
            setNotice(reportError(error));
        }
    }

    async function update(fields: { title: string } | { archived: boolean }) {
        if (!chat) return;
        setSaving(true);
        setNotice("");
        try {
            const response = await chatFetch("/" + chat.id, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                    "If-Match": '"' + chat.revision + '"',
                },
                body: JSON.stringify(fields),
            });
            setChat(readChat(await response.json()));
            setEditing(false);
            onChanged();
        } catch (error: unknown) {
            setNotice(reportError(error));
            if (error instanceof ChatHttpError && error.status === 412)
                await load(chat.id).catch((loadError: unknown) =>
                    setNotice(reportError(loadError))
                );
        } finally {
            setSaving(false);
        }
    }

    async function remove() {
        if (!chat) return;
        setSaving(true);
        try {
            await chatFetch("/" + chat.id, { method: "DELETE" });
            onDeleted();
        } catch (error: unknown) {
            setNotice(reportError(error));
        } finally {
            setSaving(false);
            setConfirmDelete(false);
        }
    }

    async function loadEarlier() {
        if (!chat || !history.next_cursor) return;
        setLoadingHistory(true);
        try {
            const response = await chatFetch(
                "/" +
                    chat.id +
                    "/messages?cursor=" +
                    encodeURIComponent(history.next_cursor)
            );
            const page = readHistory(await response.json());
            setHistory((current) => {
                if (current.next_cursor !== history.next_cursor) return current;
                return {
                    ...current,
                    items: [...page.items, ...current.items],
                    next_cursor: page.next_cursor,
                };
            });
        } catch (error: unknown) {
            setNotice(reportError(error));
        } finally {
            setLoadingHistory(false);
        }
    }

    function startTurn(turn: Turn) {
        void send({ ...turn, key: crypto.randomUUID(), leaf: history.leaf_id });
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const text = draft.trim();
        if (text && !retry && !pathBusy) startTurn({ operation: "send", text });
    }

    const pathBusy =
        switching ||
        switchingModel ||
        sending ||
        saving ||
        loadingHistory ||
        !!activeRunId;
    const statusText =
        notice ||
        (activeRun && runNotice(activeRun, !!lastMessage?.content.length)) ||
        (sending ? "Sending message…" : "");

    return (
        <section
            ref={conversationArea}
            tabIndex={-1}
            aria-label="Conversation"
            className="flex h-full min-w-0 flex-col"
        >
            {chat && (
                <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-2 sm:px-6">
                    {editing ? (
                        <form
                            className="flex flex-wrap items-center gap-2"
                            onSubmit={(event) => {
                                event.preventDefault();
                                if (title.trim())
                                    void update({ title: title.trim() });
                            }}
                        >
                            <label className="sr-only" htmlFor="chat-title">
                                Conversation title
                            </label>
                            <Input
                                id="chat-title"
                                className="w-auto max-w-full"
                                maxLength={255}
                                value={title}
                                onChange={(event) =>
                                    setTitle(event.target.value)
                                }
                            />
                            <Button
                                size="sm"
                                disabled={saving || !title.trim()}
                            >
                                Save title
                            </Button>
                            <Button
                                size="sm"
                                type="button"
                                variant="ghost"
                                onClick={() => setEditing(false)}
                            >
                                Cancel
                            </Button>
                        </form>
                    ) : (
                        <h1 className="min-w-0 flex-1 text-base font-semibold wrap-anywhere">
                            {chat.title}
                        </h1>
                    )}
                    <div className="flex flex-wrap gap-1">
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={saving || switching}
                            onClick={() => {
                                setTitle(chat.title);
                                setEditing(true);
                            }}
                        >
                            Rename
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={pathBusy}
                            onClick={() =>
                                void update({ archived: !chat.archived_at })
                            }
                        >
                            {chat.archived_at ? "Restore" : "Archive"}
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={pathBusy}
                            onClick={() => setConfirmDelete(true)}
                        >
                            Delete
                        </Button>
                    </div>
                </header>
            )}
            <div
                ref={transcript}
                className="min-h-0 flex-1 overflow-y-auto"
                onScroll={(event) => {
                    const area = event.currentTarget;
                    followTranscript.current =
                        area.scrollHeight - area.scrollTop - area.clientHeight <
                        64;
                }}
            >
                <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
                    {history.items.length === 0 && !confirmDelete && (
                        <div className="my-auto py-6 text-center">
                            {chatId && !chat ? (
                                <p
                                    role={notice ? undefined : "status"}
                                    className="text-sm text-muted-foreground"
                                >
                                    {notice
                                        ? "Could not open this conversation."
                                        : "Loading conversation…"}
                                </p>
                            ) : (
                                <>
                                    <div className="mx-auto mb-5 grid size-14 place-items-center rounded-panel bg-muted text-foreground">
                                        <MessageSquare
                                            size={23}
                                            strokeWidth={1.6}
                                            aria-hidden="true"
                                        />
                                    </div>
                                    {chat ? (
                                        <p className="text-xl font-semibold tracking-tight">
                                            Send the first message
                                        </p>
                                    ) : (
                                        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
                                            Start a conversation
                                        </h1>
                                    )}
                                    {!chat && (
                                        <Button
                                            type="button"
                                            variant="outline"
                                            className="mt-5 rounded-full"
                                            disabled={creating}
                                            onClick={onNewChat}
                                        >
                                            <Plus
                                                size={16}
                                                aria-hidden="true"
                                            />{" "}
                                            Start a chat
                                        </Button>
                                    )}
                                </>
                            )}
                        </div>
                    )}
                    {confirmDelete && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive p-3">
                            <p className="mr-auto text-sm">
                                Permanently delete this conversation?
                            </p>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setConfirmDelete(false)}
                            >
                                Keep chat
                            </Button>
                            <Button
                                size="sm"
                                variant="destructive"
                                disabled={saving}
                                onClick={() => void remove()}
                            >
                                Delete permanently
                            </Button>
                        </div>
                    )}
                    {history.next_cursor && (
                        <Button
                            size="sm"
                            variant="outline"
                            className="self-center rounded-full"
                            disabled={pathBusy}
                            onClick={() => void loadEarlier()}
                        >
                            Load earlier messages
                        </Button>
                    )}
                    {history.items.length > 0 && (
                        <ol aria-label="Chat messages" className="space-y-7">
                            {history.items.map((message) => (
                                <li
                                    key={message.id}
                                    className={cn(
                                        "min-w-0 text-sm leading-relaxed",
                                        message.role === "user"
                                            ? "ms-auto w-fit min-w-24 max-w-[93%] rounded-panel bg-muted px-4 py-3 sm:max-w-[84%]"
                                            : "w-full"
                                    )}
                                >
                                    <p className="mb-2 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                                        {message.role === "assistant" && (
                                            <span className="grid size-7 place-items-center rounded-full bg-muted text-foreground">
                                                <XenonIcon size={16} />
                                            </span>
                                        )}
                                        {message.role === "user"
                                            ? "You"
                                            : "Assistant"}
                                    </p>
                                    {messageEdit?.id === message.id ? (
                                        <form
                                            className="space-y-2"
                                            onSubmit={(event) => {
                                                event.preventDefault();
                                                const value =
                                                    messageEdit.text.trim();
                                                if (
                                                    value &&
                                                    !pathBusy &&
                                                    !retry
                                                )
                                                    startTurn({
                                                        operation: "edit",
                                                        target: message.id,
                                                        text: value,
                                                    });
                                            }}
                                        >
                                            <textarea
                                                aria-label="Edit message"
                                                className="min-h-20 w-full rounded-lg border bg-card p-2 focus-visible:outline-2 focus-visible:outline-ring"
                                                maxLength={16_000}
                                                value={messageEdit.text}
                                                disabled={sending || !!retry}
                                                onChange={(event) =>
                                                    setMessageEdit({
                                                        id: message.id,
                                                        text: event.target
                                                            .value,
                                                    })
                                                }
                                            />
                                            <div className="flex flex-wrap gap-2">
                                                <Button
                                                    size="sm"
                                                    disabled={
                                                        pathBusy ||
                                                        !!retry ||
                                                        !messageEdit.text.trim()
                                                    }
                                                >
                                                    Save and generate
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="ghost"
                                                    disabled={sending}
                                                    onClick={() =>
                                                        setMessageEdit(null)
                                                    }
                                                >
                                                    Cancel edit
                                                </Button>
                                            </div>
                                        </form>
                                    ) : (
                                        <>
                                            {message.content.map(
                                                (part, index) =>
                                                    part.type === "markdown" ? (
                                                        <Streamdown
                                                            key={index}
                                                            className="min-w-0 wrap-anywhere overflow-x-auto"
                                                            plugins={
                                                                markdownPlugins
                                                            }
                                                            isAnimating={isActive(
                                                                message.run
                                                            )}
                                                            skipHtml
                                                            disallowedElements={
                                                                unsupportedMarkdownElements
                                                            }
                                                        >
                                                            {part.text}
                                                        </Streamdown>
                                                    ) : (
                                                        <p
                                                            key={index}
                                                            className="whitespace-pre-wrap wrap-anywhere"
                                                        >
                                                            {part.text}
                                                        </p>
                                                    )
                                            )}
                                            <div className="mt-2 flex flex-wrap items-center gap-1">
                                                {chat &&
                                                    !chat.archived_at &&
                                                    (message.role ===
                                                    "assistant" ? (
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            disabled={
                                                                pathBusy ||
                                                                !!retry
                                                            }
                                                            onClick={() =>
                                                                startTurn({
                                                                    operation:
                                                                        "regenerate",
                                                                    target: message.id,
                                                                })
                                                            }
                                                        >
                                                            Regenerate
                                                        </Button>
                                                    ) : (
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            disabled={
                                                                pathBusy ||
                                                                !!retry ||
                                                                message.id.startsWith(
                                                                    "pending-"
                                                                )
                                                            }
                                                            onClick={() =>
                                                                setMessageEdit({
                                                                    id: message.id,
                                                                    text: message.content
                                                                        .map(
                                                                            (
                                                                                part
                                                                            ) =>
                                                                                part.text
                                                                        )
                                                                        .join(
                                                                            "\n"
                                                                        ),
                                                                })
                                                            }
                                                        >
                                                            Edit message
                                                        </Button>
                                                    ))}
                                                {message.versions && (
                                                    <div
                                                        role="group"
                                                        id={
                                                            "message-versions-" +
                                                            message.id
                                                        }
                                                        tabIndex={-1}
                                                        aria-label="Message versions"
                                                        className="flex items-center gap-1"
                                                    >
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            aria-label="Previous version"
                                                            disabled={
                                                                pathBusy ||
                                                                !message
                                                                    .versions
                                                                    .previous_id
                                                            }
                                                            onClick={() =>
                                                                message.versions
                                                                    ?.previous_id &&
                                                                void switchVersion(
                                                                    message
                                                                        .versions
                                                                        .previous_id
                                                                )
                                                            }
                                                        >
                                                            ‹
                                                        </Button>
                                                        <span className="text-xs text-muted-foreground">
                                                            {
                                                                message.versions
                                                                    .number
                                                            }{" "}
                                                            of{" "}
                                                            {
                                                                message.versions
                                                                    .total
                                                            }
                                                        </span>
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            aria-label="Next version"
                                                            disabled={
                                                                pathBusy ||
                                                                !message
                                                                    .versions
                                                                    .next_id
                                                            }
                                                            onClick={() =>
                                                                message.versions
                                                                    ?.next_id &&
                                                                void switchVersion(
                                                                    message
                                                                        .versions
                                                                        .next_id
                                                                )
                                                            }
                                                        >
                                                            ›
                                                        </Button>
                                                    </div>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </li>
                            ))}
                        </ol>
                    )}
                </div>
            </div>
            <div className="mx-auto w-full max-w-3xl shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-8 sm:pb-5">
                <form
                    onSubmit={submit}
                    className="relative rounded-panel border bg-card p-2 shadow-sm focus-within:border-ring sm:p-3"
                >
                    <label htmlFor="chat-composer" className="sr-only">
                        Message Xenon
                    </label>
                    <textarea
                        id="chat-composer"
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        maxLength={16_000}
                        disabled={
                            !chat ||
                            !!chat.archived_at ||
                            sending ||
                            switching ||
                            !!retry
                        }
                        placeholder={
                            chat
                                ? "Ask Xenon anything…"
                                : "Start a new chat to send a message"
                        }
                        className="block min-h-14 max-h-[22dvh] w-full resize-none rounded-lg bg-transparent px-2 py-2 text-base placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-18 sm:text-sm"
                    />
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <ModelPicker
                            busy={sending || !!activeRunId}
                            switching={switchingModel}
                            onSwitchingChange={setSwitchingModel}
                        />
                        {activeRunId ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={activeRun?.cancellation_requested}
                                onClick={() => void stop()}
                            >
                                <Square size={14} aria-hidden="true" /> Stop
                            </Button>
                        ) : retry ? (
                            <div className="flex gap-2">
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setRetry(null)}
                                >
                                    Edit draft
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={switchingModel}
                                    onClick={() => void send(retry)}
                                >
                                    Retry send
                                </Button>
                            </div>
                        ) : (
                            <Button
                                type="submit"
                                size="icon"
                                className="rounded-full"
                                disabled={
                                    !chat ||
                                    !!chat.archived_at ||
                                    !draft.trim() ||
                                    pathBusy
                                }
                                aria-label="Send message"
                            >
                                <ArrowUp size={16} aria-hidden="true" />
                            </Button>
                        )}
                    </div>
                </form>
                <p
                    role={
                        notice &&
                        activeRun?.status !== "cancelled" &&
                        activeRun?.status !== "completed"
                            ? "alert"
                            : "status"
                    }
                    className={cn(
                        "px-2 text-xs text-muted-foreground empty:hidden not-empty:pt-2",
                        notice &&
                            (!activeRun || activeRun.status === "failed") &&
                            "text-destructive"
                    )}
                >
                    {statusText}
                </p>
            </div>
        </section>
    );
}

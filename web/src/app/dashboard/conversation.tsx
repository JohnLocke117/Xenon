"use client";

import { MessageMarkdown } from "./message-markdown";
import Link from "next/link";
import { settingsPaths } from "./settings/paths";
import {
    ArrowUp,
    Square,
    Box,
    LoaderCircle,
    Info,
    TriangleAlert,
    ChevronLeft,
    ChevronRight,
} from "lucide-react";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type FormEvent,
} from "react";

import {
    Button,
    Alert,
    EmptyState,
    TextArea,
    IconButton,
} from "@johnlocke117/compass-ui";
import { cn } from "@/lib/utils";
import { ChatMenu, type ChatAction } from "./chat-management";
import { useDraft, type Submission, type Turn } from "./drafts";
import { useModelPicker } from "./active-llm";
import { MessageActions } from "./message-actions";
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

const EMPTY_HISTORY: ChatHistory = {
    leaf_id: null,
    items: [],
    next_cursor: null,
};
const RUN_POLL_MS = 1500;

function resizeComposer(input: HTMLTextAreaElement) {
    input.style.height = "0px";
    input.style.height = input.scrollHeight + "px";
}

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
        const saved: ChatMessage = {
            id: run.input_message_id,
            role: "user",
            content: [{ type: "text", text: submission.text }],
            run: null,
        };
        // A replay has no optimistic row until the original submission is confirmed.
        const items = history.items.filter(
            (item) =>
                item.id !== pendingId &&
                item.id !== run.input_message_id &&
                item.id !== run.output_message_id
        );
        return {
            ...history,
            leaf_id: run.output_message_id,
            items: [...items, saved, reply],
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
    onAction: (
        chat: SavedChat,
        action: ChatAction,
        opener: HTMLButtonElement
    ) => void;
    chatId: string | null;
    chat: SavedChat | null;
    onChatChange: (chat: SavedChat) => void;
    onBusyChange: (
        id: string | null,
        pathBusy: boolean,
        switching: boolean
    ) => void;
    managing: boolean;
    onChanged: () => void;
    createChat: (signal: AbortSignal) => Promise<SavedChat>;
    onChatCreated: (chat: SavedChat) => void;
    creating: boolean;
    reportError: (error: unknown) => string;
};

export function Conversation({
    onAction,
    chatId,
    chat,
    onChatChange,
    onBusyChange,
    managing,
    onChanged,
    createChat,
    onChatCreated,
    creating,
    reportError,
}: Props) {
    const [history, setHistory] = useState<ChatHistory>(EMPTY_HISTORY);
    const { draft, setDraft, promote, retry, setRetry, remember } =
        useDraft(chatId);
    const [notice, setNotice] = useState("");
    const [sending, setSending] = useState(false);
    const [loadingHistory, setLoadingHistory] = useState(false);
    const [switching, setSwitching] = useState(false);
    const [switchingModel, setSwitchingModel] = useState(false);
    const [edit, setMessageEdit] = useState<{
        id: string;
        text: string;
    } | null>(() =>
        retry?.operation === "edit"
            ? { id: retry.target, text: retry.text }
            : null
    );
    // Preserve only unresolved submissions when a chat becomes read-only.
    const archived = !!chat?.archived_at;
    if (archived && edit && retry?.operation !== "edit") setMessageEdit(null);
    const messageEdit = archived ? null : edit;
    const controller = useRef<AbortController | null>(null);
    const conversationArea = useRef<HTMLElement>(null);
    const composerInput = useRef<HTMLTextAreaElement>(null);
    const messageEditor = useRef<HTMLTextAreaElement>(null);
    const pendingFocus = useRef<string | null>(null);
    const wasArchived = useRef(archived);
    const versionFocus = useRef<string | null>(null);
    const transcript = useRef<HTMLDivElement>(null);
    const followTranscript = useRef(false);
    const createdChatId = useRef<string | null>(null);

    const editingMessageId = messageEdit?.id;
    useEffect(() => {
        if (editingMessageId) messageEditor.current?.focus();
    }, [editingMessageId]);

    const mountComposer = useCallback((input: HTMLTextAreaElement | null) => {
        composerInput.current = input;
        if (!input) return;
        // Compass adds a visible character counter when given a maxLength prop.
        input.maxLength = 16_000;
        if (window.CSS?.supports("field-sizing", "content")) return;
        resizeComposer(input);
        if (typeof ResizeObserver === "undefined") return;
        let width = input.getBoundingClientRect().width;
        const observer = new ResizeObserver(() => {
            const nextWidth = input.getBoundingClientRect().width;
            if (nextWidth === width) return;
            width = nextWidth;
            resizeComposer(input);
        });
        observer.observe(input);
        return () => {
            observer.disconnect();
            composerInput.current = null;
        };
    }, []);

    useLayoutEffect(() => {
        const input = composerInput.current;
        if (input && !window.CSS?.supports("field-sizing", "content"))
            resizeComposer(input);
    }, [draft]);

    useLayoutEffect(() => {
        const area = transcript.current;
        if (area?.clientHeight && followTranscript.current)
            area.scrollTop = area.scrollHeight;
    }, [history.items]);

    const load = useCallback(
        async (id: string, signal?: AbortSignal, replacePath = false) => {
            const conversation = await readConversation(id, signal);
            if (!signal?.aborted) {
                onChatChange(conversation.chat);
                setHistory((current) =>
                    replacePath
                        ? conversation.history
                        : mergeHistory(current, conversation.history)
                );
            }
        },
        [onChatChange]
    );

    useEffect(() => {
        const version = versionFocus.current;
        if (!version) return;
        versionFocus.current = null;
        const target = document.getElementById("message-versions-" + version);
        (target ?? conversationArea.current)?.focus({ preventScroll: true });
    }, [history]);

    useEffect(() => () => controller.current?.abort(), []);

    useEffect(() => {
        if (!chatId || chatId === createdChatId.current) return;
        const loadController = new AbortController();
        void readConversation(chatId, loadController.signal)
            .then((conversation) => {
                if (loadController.signal.aborted) return;
                onChatChange(conversation.chat);
                setHistory((current) =>
                    mergeHistory(current, conversation.history)
                );
            })
            .catch((error: unknown) => {
                if (!loadController.signal.aborted)
                    setNotice(reportError(error));
            });
        return () => loadController.abort();
    }, [chatId, onChatChange, reportError]);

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
        if (
            !ready ||
            (chatId && !chat) ||
            chat?.archived_at ||
            (!chatId && submission.operation !== "send") ||
            controller.current ||
            activeRunId
        )
            return;
        let targetId = chatId;
        const requestController = new AbortController();
        controller.current = requestController;
        setSending(true);
        setNotice("");
        const replay = retry === submission;
        const optimisticId = "pending-" + submission.key;
        const branch = submission.operation !== "send";
        if (submission.operation === "send" && !replay) {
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
            if (!targetId) {
                const created = await createChat(requestController.signal);
                if (requestController.signal.aborted) return;
                targetId = created.id;
                promote(targetId);
                createdChatId.current = targetId;
                onChatCreated(created);
            }

            // A route change can abort our reader after the server has committed.
            remember(targetId, submission);
            const response = await chatFetch("/" + targetId + "/runs", {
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
                setRetry(null, targetId);
                if (submission.operation === "send") setDraft("", targetId);
                if (submission.operation === "edit") setMessageEdit(null);
                await load(targetId, requestController.signal, branch);
                onChanged();
                return;
            }
            if (!response.body)
                throw new Error("The response stream was missing.");
            for await (const event of readChatEvents(response.body)) {
                if (event.type === "accepted") {
                    setRetry(null, targetId);
                    accepted = event.run;
                    const run = event.run;
                    if (submission.operation === "send") setDraft("", targetId);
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
            setNotice(
                terminal.status === "completed"
                    ? runNotice(terminal, receivedText)
                    : ""
            );
            await load(targetId, requestController.signal, branch);
        } catch (error: unknown) {
            if (requestController.signal.aborted) return;
            setNotice(reportError(error));
            if (!accepted) {
                pendingFocus.current =
                    submission.operation === "edit"
                        ? "message-editor"
                        : "chat-composer";
                setHistory((current) => ({
                    ...current,
                    items: current.items.filter(
                        (message) => message.id !== optimisticId
                    ),
                }));
                if (
                    targetId &&
                    (!(error instanceof ChatHttpError) || error.status >= 500)
                ) {
                    pendingFocus.current = "retry-send";
                    setRetry(submission, targetId);
                    return;
                }
                setRetry(null, targetId);
            }
            if (
                targetId &&
                !terminal &&
                (accepted ||
                    (error instanceof ChatHttpError && error.status === 409))
            ) {
                await load(targetId, requestController.signal, branch).catch(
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
        if (
            !chatId ||
            !history.leaf_id ||
            controller.current ||
            activeRunId ||
            retry
        )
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
            onChatChange(selected);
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
        if (ready && text && !composerDisabled && !interactionBusy)
            startTurn({ operation: "send", text });
    }

    const pathBusy =
        switching ||
        switchingModel ||
        sending ||
        loadingHistory ||
        !!activeRunId;
    useEffect(() => {
        onBusyChange(chatId, pathBusy, switching);
    }, [chatId, onBusyChange, pathBusy, switching]);
    const interactionBusy = pathBusy || managing;
    const composerDisabled =
        (chatId !== null && !chat) ||
        archived ||
        !!messageEdit ||
        creating ||
        sending ||
        switching ||
        !!retry;
    const empty =
        !chat?.archived_at && history.items.length === 0 && (!chatId || !!chat);
    const { picker, setup, ready } = useModelPicker({
        busy: sending || !!activeRunId,
        switching: switchingModel,
        onSwitchingChange: setSwitchingModel,
    });
    const modelHint =
        setup === "connect"
            ? "Connect a model to send, edit or regenerate messages."
            : setup === "choose"
              ? "Choose a model to send messages."
              : undefined;

    useLayoutEffect(() => {
        if (wasArchived.current && !archived)
            pendingFocus.current = retry ? "retry-send" : "chat-composer";
        wasArchived.current = archived;
        const id = pendingFocus.current;
        if (!id || sending || managing) return;
        pendingFocus.current = null;
        // A network failure must not take focus from another interaction.
        if (
            document.querySelector('[role="dialog"]') ||
            (document.activeElement !== document.body &&
                !conversationArea.current?.contains(document.activeElement))
        )
            return;
        const target = document.getElementById(id);
        if (target && !target.matches(":disabled")) target.focus();
        else conversationArea.current?.focus();
    }, [archived, sending, managing, retry, editingMessageId]);

    const recovery =
        activeRun?.status === "failed" || activeRun?.status === "interrupted";
    const statusText =
        notice ||
        (activeRun && runNotice(activeRun, !!lastMessage?.content.length)) ||
        (sending ? "Sending message…" : "");

    return (
        <section
            ref={conversationArea}
            tabIndex={-1}
            aria-label="Conversation"
            className={cn(
                "flex h-full min-w-0 flex-col",
                empty && "overflow-y-auto"
            )}
        >
            {chat && (
                <header className="flex min-h-16 sm:min-h-[68px] shrink-0 items-center py-2 pe-4 ps-14 md:px-9">
                    <h1
                        className="min-w-0 truncate text-base font-medium"
                        title={chat.title}
                    >
                        {chat.title}
                    </h1>
                    <div className="ms-auto flex items-center gap-2">
                        {chat.archived_at && (
                            <>
                                <strong className="text-sm">Archived</strong>
                                <Button
                                    appearance="secondary"
                                    disabled={interactionBusy}
                                    onClick={(event) =>
                                        onAction(
                                            chat,
                                            "archive",
                                            event.currentTarget
                                        )
                                    }
                                >
                                    Restore
                                </Button>
                            </>
                        )}
                        <ChatMenu
                            header
                            selected
                            chat={chat}
                            renameDisabled={managing || switching}
                            mutationDisabled={interactionBusy}
                            onAction={(action, opener) =>
                                onAction(chat, action, opener)
                            }
                        />
                    </div>
                </header>
            )}
            <div
                ref={transcript}
                hidden={empty}
                className="min-h-0 flex-1 overflow-y-auto"
                onScroll={(event) => {
                    const area = event.currentTarget;
                    followTranscript.current =
                        area.scrollHeight - area.scrollTop - area.clientHeight <
                        64;
                }}
            >
                <div className="mx-auto flex min-h-full w-full max-w-[784px] flex-col gap-5 px-4 py-7 sm:px-8 sm:pt-[42px]">
                    {chatId && !chat && !history.items.length && (
                        <p
                            role={notice ? undefined : "status"}
                            className="my-auto text-center text-sm text-muted-foreground"
                        >
                            {notice
                                ? "Could not open this conversation."
                                : "Loading conversation…"}
                        </p>
                    )}
                    {history.next_cursor && (
                        <Button
                            size="sm"
                            appearance="secondary"
                            className="self-center"
                            disabled={interactionBusy}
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
                                        "flex flex-col min-w-0 text-base leading-6",
                                        message.role === "user" &&
                                            messageEdit?.id !== message.id
                                            ? "ms-auto max-w-[93%] items-end sm:max-w-[84%]"
                                            : "w-full"
                                    )}
                                >
                                    {messageEdit?.id === message.id ? (
                                        <>
                                            <form
                                                className="message-editor w-full space-y-3 rounded-control border bg-card px-5 py-3 focus-within:border-ring"
                                                onSubmit={(event) => {
                                                    event.preventDefault();
                                                    const value =
                                                        messageEdit.text.trim();
                                                    if (
                                                        value &&
                                                        !interactionBusy &&
                                                        !retry
                                                    )
                                                        startTurn({
                                                            operation: "edit",
                                                            target: message.id,
                                                            text: value,
                                                        });
                                                }}
                                            >
                                                <TextArea
                                                    autoGrow
                                                    hideLabel
                                                    id="message-editor"
                                                    ref={messageEditor}
                                                    label="Edit message"
                                                    appearance="embedded"
                                                    maxLength={16_000}
                                                    value={messageEdit.text}
                                                    disabled={
                                                        sending || !!retry
                                                    }
                                                    onChange={(event) =>
                                                        setMessageEdit({
                                                            id: message.id,
                                                            text: event.target
                                                                .value,
                                                        })
                                                    }
                                                />
                                                <div className="flex flex-wrap justify-end gap-2">
                                                    <Button
                                                        type="button"

                                                        appearance="quiet"
                                                        disabled={sending}
                                                        onClick={() => {
                                                            pendingFocus.current =
                                                                "edit-" +
                                                                message.id;
                                                            setMessageEdit(
                                                                null
                                                            );
                                                            if (
                                                                retry?.operation ===
                                                                "edit"
                                                            ) {
                                                                setRetry(null);
                                                                setNotice("");
                                                            }
                                                        }}
                                                    >
                                                        Cancel
                                                    </Button>
                                                    <Button
                                                        type="submit"

                                                        disabled={
                                                            interactionBusy ||
                                                            !!retry ||
                                                            !ready ||
                                                            !messageEdit.text.trim()
                                                        }
                                                    >
                                                        Save and generate
                                                    </Button>
                                                </div>
                                            </form>
                                            <p className="flex items-center gap-2 mt-3 text-sm text-[var(--compass-color-status-info-text)]">
                                                <Info size={16} aria-hidden />
                                                Your original message and
                                                replies will remain available.
                                            </p>
                                        </>
                                    ) : (
                                        <>
                                            {message.content.map(
                                                (part, index) =>
                                                    part.type === "markdown" ? (
                                                        <MessageMarkdown
                                                            key={index}
                                                            text={part.text}
                                                            streaming={isActive(
                                                                message.run
                                                            )}
                                                        />
                                                    ) : (
                                                        <p
                                                            key={index}
                                                            className={cn(
                                                                "whitespace-pre-wrap wrap-anywhere",
                                                                message.role ===
                                                                    "user" &&
                                                                    "rounded-control bg-muted px-5 py-4"
                                                            )}
                                                        >
                                                            {part.text}
                                                        </p>
                                                    )
                                            )}
                                        </>
                                    )}
                                    {message === lastMessage &&
                                        recovery &&
                                        activeRun && (
                                            <Alert
                                                className="my-3"
                                                role="alert"
                                                tone={
                                                    activeRun.status ===
                                                    "failed"
                                                        ? "error"
                                                        : "warning"
                                                }
                                                heading={
                                                    activeRun.status ===
                                                    "failed"
                                                        ? "Response failed"
                                                        : "Response interrupted"
                                                }
                                                action={
                                                    !chat?.archived_at &&
                                                    ready &&
                                                    !interactionBusy &&
                                                    !retry
                                                        ? {
                                                              label: "Regenerate",
                                                              onClick: () =>
                                                                  startTurn({
                                                                      operation:
                                                                          "regenerate",
                                                                      target: message.id,
                                                                  }),
                                                          }
                                                        : undefined
                                                }
                                            >
                                                {activeRun.status ===
                                                "interrupted" ? (
                                                    "Xenon recovered the last saved text. Some of the response may be missing."
                                                ) : (
                                                    <>
                                                        <span>
                                                            {runNotice(
                                                                activeRun
                                                            )}
                                                        </span>{" "}
                                                        {message.content
                                                            .length > 0
                                                            ? "The text above is still available to copy."
                                                            : "Try generating the response again."}
                                                    </>
                                                )}
                                            </Alert>
                                        )}
                                    {message === lastMessage &&
                                        activeRun?.status === "cancelled" &&
                                        !notice &&
                                        !retry && (
                                            <p
                                                role="status"
                                                className="my-4 flex items-center gap-2 text-sm text-muted-foreground"
                                            >
                                                <Square size={14} aria-hidden />
                                                {statusText}
                                            </p>
                                        )}
                                    <div className="flex flex-wrap items-center gap-3 mt-1">
                                        <span className="sr-only">
                                            {message.role === "user"
                                                ? "You"
                                                : "Assistant"}
                                        </span>
                                        {messageEdit?.id !== message.id &&
                                            !isActive(message.run) && (
                                                <MessageActions
                                                    modelHint={modelHint}
                                                    message={message}
                                                    readOnly={
                                                        !chat ||
                                                        !!chat.archived_at ||
                                                        (recovery &&
                                                            message ===
                                                                lastMessage)
                                                    }
                                                    busy={
                                                        !ready ||
                                                        interactionBusy ||
                                                        !!retry
                                                    }
                                                    onEdit={(text) =>
                                                        setMessageEdit({
                                                            id: message.id,
                                                            text,
                                                        })
                                                    }
                                                    onRegenerate={() =>
                                                        startTurn({
                                                            operation:
                                                                "regenerate",
                                                            target: message.id,
                                                        })
                                                    }
                                                />
                                            )}
                                        {messageEdit?.id !== message.id &&
                                            message.versions && (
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
                                                        appearance="quiet"
                                                        aria-label="Previous version"
                                                        disabled={
                                                            interactionBusy ||
                                                            !!retry ||
                                                            !message.versions
                                                                .previous_id
                                                        }
                                                        onClick={() =>
                                                            message.versions
                                                                ?.previous_id &&
                                                            void switchVersion(
                                                                message.versions
                                                                    .previous_id
                                                            )
                                                        }
                                                    >
                                                        <ChevronLeft
                                                            size={16}
                                                        />
                                                    </Button>
                                                    <span className="text-xs text-muted-foreground">
                                                        {
                                                            message.versions
                                                                .number
                                                        }{" "}
                                                        /{" "}
                                                        {message.versions.total}
                                                    </span>
                                                    <Button
                                                        size="sm"
                                                        appearance="quiet"
                                                        aria-label="Next version"
                                                        disabled={
                                                            interactionBusy ||
                                                            !!retry ||
                                                            !message.versions
                                                                .next_id
                                                        }
                                                        onClick={() =>
                                                            message.versions
                                                                ?.next_id &&
                                                            void switchVersion(
                                                                message.versions
                                                                    .next_id
                                                            )
                                                        }
                                                    >
                                                        <ChevronRight
                                                            size={16}
                                                        />
                                                    </Button>
                                                </div>
                                            )}
                                    </div>
                                </li>
                            ))}
                        </ol>
                    )}
                    {!empty &&
                        !retry &&
                        ((!recovery && activeRun?.status !== "cancelled") ||
                            notice) &&
                        statusText && (
                            <p
                                role="status"
                                className="flex items-center gap-2 text-sm text-muted-foreground"
                            >
                                {activeRunId && (
                                    <LoaderCircle
                                        aria-hidden
                                        size={16}
                                        className="motion-safe:animate-spin"
                                    />
                                )}
                                {statusText}
                            </p>
                        )}
                </div>
            </div>
            {chat?.archived_at ? (
                <div className="mx-auto w-full max-w-[784px] px-4 sm:px-8">
                    <p className="flex items-center gap-2 border-t pt-10 pb-20 text-sm text-[var(--compass-color-status-info-text)]">
                        <Info size={16} aria-hidden className="shrink-0" />{" "}
                        Restore this conversation to send, edit or regenerate
                        messages.
                    </p>
                </div>
            ) : (
                <div
                    className={cn(
                        "conversation-composer mx-auto w-full max-w-[784px] shrink-0 px-4 pb-[max(2.25rem,env(safe-area-inset-bottom))] sm:px-8 sm:pb-8",
                        empty && "my-auto pt-2 pb-8",
                        empty && setup === "choose" && "sm:pt-10"
                    )}
                >
                    {empty && setup === "connect" ? (
                        <EmptyState
                            layout="onboarding"
                            icon={<Box />}
                            className="mx-auto max-w-[600px] sm:-translate-y-10"
                            heading="Connect a model"
                            action={
                                <Link
                                    href={settingsPaths.models}
                                    className="inline-flex h-10 items-center rounded-control bg-primary px-4 text-sm text-primary-foreground"
                                >
                                    Add configuration
                                </Link>
                            }
                        >
                            <span className="mx-auto block max-w-80">
                                Add an OpenRouter API key and choose a model to
                                start chatting.
                            </span>
                        </EmptyState>
                    ) : (
                        empty && (
                            <h2 className="mb-8 text-center font-editorial text-4xl sm:text-[40px] leading-12">
                                What’s on your mind?
                            </h2>
                        )
                    )}
                    {retry && (
                        <div
                            role={sending ? "status" : "alert"}
                            className="mb-6 space-y-1 text-sm"
                        >
                            <p
                                className={cn(
                                    "flex items-center gap-2 font-medium",
                                    !sending &&
                                        "text-[var(--compass-color-status-warning-text)]"
                                )}
                            >
                                {!sending && (
                                    <TriangleAlert
                                        aria-hidden
                                        size={18}
                                        className="shrink-0"
                                    />
                                )}
                                {sending
                                    ? "Retrying your message…"
                                    : "We couldn’t confirm whether your message was sent."}
                            </p>
                            <p
                                className={cn(
                                    "text-muted-foreground",
                                    !sending && "ps-6"
                                )}
                            >
                                {sending
                                    ? "Checking whether Xenon already received it."
                                    : "You can safely retry without sending it twice."}
                            </p>
                        </div>
                    )}
                    {!(empty && setup === "connect") && (
                        <form
                            onSubmit={submit}
                            className="relative rounded-control border bg-card px-3 pt-2 pb-3 focus-within:border-ring [&_textarea]:px-2"
                        >
                            <TextArea
                                label="Message Xenon"
                                hideLabel
                                appearance="embedded"
                                autoGrow
                                ref={mountComposer}
                                id="chat-composer"
                                value={draft}
                                onChange={(event) =>
                                    setDraft(event.target.value)
                                }
                                disabled={composerDisabled}
                                placeholder={
                                    messageEdit
                                        ? "Finish editing to send a new message."
                                        : "Ask Xenon"
                                }
                                enterKeyHint="send"
                                rows={1}
                                onKeyDown={(event) => {
                                    if (
                                        event.key !== "Enter" ||
                                        event.shiftKey ||
                                        event.nativeEvent.isComposing ||
                                        event.nativeEvent.keyCode === 229
                                    )
                                        return;
                                    event.preventDefault();
                                    if (!event.repeat)
                                        event.currentTarget.form?.requestSubmit();
                                }}
                            />
                            <div
                                className={cn(
                                    "flex flex-wrap items-center justify-end gap-2",
                                    retry
                                        ? "mt-[22px] sm:justify-between"
                                        : "mt-3.5 sm:mt-2.5"
                                )}
                            >
                                {picker}
                                {activeRunId ? (
                                    <IconButton
                                        type="button"
                                        aria-label="Stop"
                                        icon={<Square fill="currentColor" />}
                                        appearance="primary"
                                        disabled={
                                            activeRun?.cancellation_requested
                                        }
                                        onClick={() => void stop()}
                                    />
                                ) : retry ? (
                                    <div className="flex min-w-0 shrink-0 flex-wrap justify-end gap-2">
                                        <Button
                                            type="button"
                                            appearance="secondary"
                                            disabled={sending}
                                            onClick={() => {
                                                pendingFocus.current =
                                                    retry.operation === "edit"
                                                        ? "message-editor"
                                                        : retry.operation ===
                                                            "regenerate"
                                                          ? "regenerate-" +
                                                            retry.target
                                                          : "chat-composer";
                                                setRetry(null);
                                                setNotice("");
                                            }}
                                        >
                                            {retry.operation === "regenerate"
                                                ? "Cancel retry"
                                                : retry.operation === "edit"
                                                  ? "Edit message"
                                                  : "Edit draft"}
                                        </Button>
                                        <Button
                                            type="button"
                                            id="retry-send"
                                            leadingIcon={
                                                sending ? (
                                                    <LoaderCircle className="motion-safe:animate-spin" />
                                                ) : undefined
                                            }
                                            disabled={
                                                !ready ||
                                                interactionBusy ||
                                                !chat
                                            }
                                            onClick={() => void send(retry)}
                                        >
                                            Retry send
                                        </Button>
                                    </div>
                                ) : (
                                    <IconButton
                                        icon={<ArrowUp />}
                                        appearance="primary"
                                        type="submit"
                                        disabled={
                                            composerDisabled ||
                                            !ready ||
                                            !draft.trim() ||
                                            interactionBusy
                                        }
                                        aria-label="Send message"
                                        aria-describedby={
                                            modelHint ? "model-hint" : undefined
                                        }
                                    />
                                )}
                            </div>
                        </form>
                    )}
                    {modelHint && (!empty || setup === "choose") && (
                        <p
                            id="model-hint"
                            role="status"
                            className="mt-3 text-center text-sm text-muted-foreground"
                        >
                            {modelHint}
                        </p>
                    )}
                    {empty && notice && !retry && (
                        <Alert role="alert" tone="error" heading={notice} />
                    )}
                </div>
            )}
        </section>
    );
}

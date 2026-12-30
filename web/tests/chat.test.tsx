// @vitest-environment jsdom

import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { DraftProvider } from "@/app/dashboard/drafts";
import { Chat } from "@/app/dashboard/chat";
import {
    readChatEvents,
    type ChatRun,
    type SavedChat,
} from "@/lib/chat-client";

const navigate = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigate }));
vi.mock("streamdown", () => ({
    Streamdown: ({ children }: { children: string }) => <div>{children}</div>,
}));

beforeEach(() => {
    // Radix measures focused tooltip triggers. jsdom has no layout engine.
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        }
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
});

const id = "chat_01988150ab0070008000000000000001";
const userId = "msg_01988150ab0070008000000000000002";
const assistantId = "msg_01988150ab0070008000000000000003";
const runId = "run_01988150ab0070008000000000000004";
const saved: SavedChat = {
    id,
    title: "Planning",
    leaf_id: null,
    archived_at: null,
    revision: 1,
};
const run: ChatRun = {
    id: runId,
    input_message_id: userId,
    output_message_id: assistantId,
    status: "running",
    cancellation_requested: false,
    finish_reason: null,
    problem: null,
};
const message = (messageId: string, text: string, generation?: typeof run) => ({
    id: messageId,
    role: generation ? "assistant" : "user",
    content: [{ type: generation ? "markdown" : "text", text }],
    run: generation ?? null,
});
const page = (
    items: ReturnType<typeof message>[] = [],
    cursor: string | null = null
) =>
    Response.json({
        leaf_id: items.at(-1)?.id ?? null,
        items,
        next_cursor: cursor,
    });

function stream() {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(
        new ReadableStream<Uint8Array>({
            start(value) {
                controller = value;
            },
        }),
        { headers: { "Content-Type": "text/event-stream" } }
    );
    return {
        response,
        send(type: string, data: unknown) {
            controller.enqueue(
                new TextEncoder().encode(
                    "event: " +
                        type +
                        "\ndata: " +
                        JSON.stringify(data) +
                        "\n\n"
                )
            );
        },
        close() {
            controller.close();
        },
    };
}

function installFetch(
    endpoint: (
        path: string,
        options?: RequestInit
    ) => Response | Promise<Response | undefined> | undefined,
    chats = [saved]
) {
    const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
        const reply = await endpoint(path, options);
        if (reply) return reply;
        if (path === "/api/llm/configurations")
            return Response.json([
                {
                    id: "test",
                    name: "Default",
                    model: "mock",
                    provider: "mock",
                },
            ]);
        if (path === "/api/llm/active")
            return Response.json({
                configuration: {
                    id: "test",
                    name: "Default",
                    model: "mock",
                    provider: "mock",
                },
                switching_blocked: false,
            });
        if (path.startsWith("/api/chats?"))
            return Response.json({ items: chats, next_cursor: null });
        if (path === "/api/chats/" + id) return Response.json(saved);
        if (path === "/api/chats/" + id + "/messages") return page();
        throw new Error("Unexpected request " + path);
    });
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
}

function compose(text: string) {
    fireEvent.change(screen.getByRole("textbox", { name: "Message Xenon" }), {
        target: { value: text },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

test("Enter creates a chat and sends the first draft without remounting the composer", async () => {
    const output = stream();
    let persisted: ReturnType<typeof message>[] = [];
    const fetcher = installFetch((path, options) => {
        if (path === "/api/chats" && options?.method === "POST")
            return Response.json(saved);
        if (path.endsWith("/runs")) return output.response;
        if (path.endsWith("/messages")) return page(persisted);
    }, []);

    render(<Chat initialChatId={null} />);
    const composer = screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message Xenon",
    });
    expect(
        screen.getByRole("heading", { name: "What’s on your mind?" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start a chat" })).toBeNull();
    expect(composer.disabled).toBe(false);
    await screen.findByText("Default", { selector: "span" });
    const text = "First line\nSecond line";
    fireEvent.change(composer, { target: { value: text } });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });
    expect(fetcher.mock.calls.some(([path]) => path === "/api/chats")).toBe(
        false
    );

    fireEvent.keyDown(composer, { key: "Enter" });
    fireEvent.keyDown(composer, { key: "Enter", repeat: true });
    await screen.findByRole("heading", { name: saved.title });
    await waitFor(() =>
        expect(fetcher).toHaveBeenCalledWith(
            "/api/chats/" + id + "/runs",
            expect.objectContaining({
                body: JSON.stringify({
                    expected_leaf_id: null,
                    content: [{ type: "text", text }],
                }),
            })
        )
    );
    expect(
        fetcher.mock.calls.filter(([path]) => path === "/api/chats")
    ).toHaveLength(1);
    expect(window.location.search).toBe("?chat=" + id);
    expect(
        screen.queryByRole("heading", { name: "What’s on your mind?" })
    ).toBeNull();

    const completed = { ...run, status: "completed" as const };
    persisted = [
        message(userId, text),
        message(assistantId, "First response", completed),
    ];
    await act(async () => {
        output.send("accepted", run);
        output.send("delta", { text: "First response" });
        output.send("terminal", completed);
        output.close();
    });
    await screen.findByText("First response");
    expect(screen.getByRole("textbox", { name: "Message Xenon" })).toBe(
        composer
    );
    expect(composer.value).toBe("");
});

test("keeps the first draft available when creating a chat fails", async () => {
    const fetcher = installFetch((path, options) => {
        if (path === "/api/chats" && options?.method === "POST")
            return Response.json(
                { detail: "Could not create chat." },
                { status: 503 }
            );
    }, []);
    render(<Chat initialChatId={null} />);
    await screen.findByText("Default", { selector: "span" });
    compose("Keep my first draft");

    await screen.findByText("Could not create chat.");
    expect(
        screen.getByRole("heading", { name: "What’s on your mind?" })
    ).toBeTruthy();
    expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Message Xenon",
        }).value
    ).toBe("Keep my first draft");
    expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Send message" })
            .disabled
    ).toBe(false);
    expect(fetcher.mock.calls.some(([path]) => path.endsWith("/runs"))).toBe(
        false
    );
});

test("each message offers copy and the action for its author", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const userText = "My project notes";
    const response = "**Suggested plan**";
    installFetch((path) => {
        if (path.endsWith("/messages"))
            return page([
                message(userId, userText),
                message(assistantId, response, { ...run, status: "completed" }),
            ]);
    });
    render(<Chat initialChatId={id} />);

    const list = await screen.findByRole("list", { name: "Chat messages" });
    const [user, model] = within(list).getAllByRole("listitem");
    const userActions = within(user);
    const modelActions = within(model);
    expect(
        userActions.getByRole("button", { name: "Edit message" })
    ).toBeTruthy();
    expect(
        userActions.queryByRole("button", { name: "Regenerate" })
    ).toBeNull();
    expect(
        modelActions.getByRole("button", { name: "Regenerate" })
    ).toBeTruthy();
    expect(
        modelActions.queryByRole("button", { name: "Edit message" })
    ).toBeNull();
    fireEvent.click(userActions.getByRole("button", { name: "Copy message" }));
    fireEvent.click(modelActions.getByRole("button", { name: "Copy message" }));
    await waitFor(() =>
        expect(modelActions.getByRole("status").textContent).toBe("Copied")
    );
    expect(writeText.mock.calls).toEqual([[userText], [response]]);
});

test("creates a chat, streams a saved turn, stops it, and reopens the partial output", async () => {
    const output = stream();
    const cancelled: ChatRun = {
        ...run,
        status: "cancelled",
        cancellation_requested: true,
    };
    let persisted: ReturnType<typeof message>[] = [];
    const fetcher = installFetch((path, options) => {
        if (path === "/api/chats" && options?.method === "POST")
            return Response.json(saved);
        if (path.endsWith("/messages")) return page(persisted);
        if (path.endsWith("/runs")) return output.response;
        if (path.endsWith("/cancellation"))
            return Response.json({ ...run, cancellation_requested: true });
    });
    const app = render(<Chat initialChatId={null} />);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await screen.findByRole("heading", { name: saved.title });
    expect(
        screen.getByRole("heading", { name: "What’s on your mind?" })
    ).toBeTruthy();
    expect(new URL(window.location.href).searchParams.get("chat")).toBe(id);
    compose("Where should we start?");
    await within(
        screen.getByRole("list", { name: "Chat messages" })
    ).findByText("Where should we start?");
    await act(async () => {
        output.send("accepted", run);
        output.send("delta", { text: "Saved partial" });
    });
    await screen.findByText("Saved partial");
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(screen.queryByRole("region", { name: "Recents" })).toBeNull();
    const rail = within(screen.getByRole("navigation", { name: "Workspace" }));
    expect(rail.getByRole("button", { name: "New chat" })).toBeTruthy();
    expect(
        rail.getByRole("button", { name: "Search conversations" })
    ).toBeTruthy();
    expect(
        rail.getByRole("link", { name: "Settings" }).getAttribute("href")
    ).toBe("/dashboard/settings");
    fireEvent.click(rail.getByRole("button", { name: "Expand sidebar" }));
    expect(
        rail
            .getByRole("button", { name: saved.title })
            .getAttribute("aria-current")
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await screen.findByText("Stopping response…");
    persisted = [
        message(userId, "Where should we start?"),
        message(assistantId, "Saved partial", cancelled),
    ];
    await act(async () => {
        output.send("terminal", cancelled);
        output.close();
    });
    await screen.findByText("Response stopped.");
    expect(fetcher).toHaveBeenCalledWith(
        "/api/chats/" + id + "/runs",
        expect.objectContaining({
            body: JSON.stringify({
                expected_leaf_id: null,
                content: [{ type: "text", text: "Where should we start?" }],
            }),
        })
    );
    app.unmount();
    render(<Chat initialChatId={id} />);
    await screen.findByText("Saved partial");
});

test("switches the account model from the composer and keeps the draft through an activation conflict", async () => {
    const first = {
        id: "first",
        name: "First",
        provider: "mock",
        model: "mock",
    };
    const second = { ...first, id: "second", name: "Second" };
    let configuration = first;
    let blocked = false;
    let conflict = true;
    const fetcher = installFetch((path, options) => {
        if (path === "/api/llm/configurations")
            return Response.json([first, second]);
        if (path !== "/api/llm/active") return;
        if (options?.method === "PUT") {
            expect(JSON.parse(String(options.body))).toEqual({
                configuration_id: second.id,
            });
            if (conflict) {
                blocked = true;
                return Response.json(
                    { detail: "Wait for the active response." },
                    { status: 409 }
                );
            }
            configuration = second;
        }
        return Response.json({ configuration, switching_blocked: blocked });
    });
    render(<Chat initialChatId={id} />);
    await screen.findByRole("heading", { name: saved.title });
    const composer = screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message Xenon",
    });
    Object.assign(HTMLElement.prototype, {
        scrollIntoView: vi.fn(),
        hasPointerCapture: () => false,
    });
    const picker = await screen.findByRole<HTMLButtonElement>("combobox", {
        name: "Choose model",
    });
    await waitFor(() => expect(picker.textContent).toContain("First"));
    fireEvent.change(composer, { target: { value: "Keep this draft" } });
    async function selectSecond() {
        fireEvent.keyDown(picker, { key: "ArrowDown" });
        const option = await screen.findByRole("option", {
            name: "Second",
        });
        fireEvent.keyDown(option, { key: "Enter" });
    }
    await selectSecond();
    await screen.findByRole("alert", { name: "" });
    expect(picker.textContent).toContain("First");
    expect(composer.value).toBe("Keep this draft");
    await waitFor(() => expect(picker.disabled).toBe(true));

    conflict = false;
    blocked = false;
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(picker.disabled).toBe(false));
    await selectSecond();
    await waitFor(() => expect(picker.textContent).toContain("Second"));
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(picker);
    expect(composer.value).toBe("Keep this draft");
    expect(
        fetcher.mock.calls.filter(([, options]) => options?.method === "PUT")
    ).toHaveLength(2);
});

test("replays an ambiguous submission using the same key and saved output", async () => {
    let attempts = 0;
    const keys: string[] = [];
    const complete: ChatRun = {
        ...run,
        status: "completed",
        finish_reason: "stop",
    };
    installFetch((path, options) => {
        if (path.endsWith("/messages") && attempts === 2)
            return page([
                message(userId, "Hello"),
                message(assistantId, "Already saved", complete),
            ]);
        if (!path.endsWith("/runs")) return;
        keys.push(new Headers(options?.headers).get("Idempotency-Key") ?? "");
        attempts += 1;
        if (attempts === 1)
            return Response.json({ detail: "Disconnected" }, { status: 502 });
        return Response.json(complete);
    });
    render(<Chat initialChatId={id} />);
    await screen.findByRole("heading", { name: saved.title });
    compose("Hello");
    fireEvent.click(await screen.findByRole("button", { name: "Retry send" }));
    await screen.findByText("Already saved");
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]);
});

async function chooseChatAction(title: string, action: string) {
    fireEvent.keyDown(
        await screen.findByRole("button", { name: `Actions for ${title}` }),
        { key: "ArrowDown" }
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: action }));
}

test("renames, archives, restores, and removes a chat with confirmation", async () => {
    let chat = saved;
    const fetcher = installFetch((path, options) => {
        if (path.endsWith("/messages"))
            return page([message(userId, "Original")]);
        if (path.startsWith("/api/chats?")) {
            return Response.json({
                items: chat.archived_at ? [] : [chat],
                next_cursor: null,
            });
        }
        if (path.includes("/search?")) {
            return Response.json({
                items: [
                    {
                        chat_id: id,
                        message_id: null,
                        title: chat.title,
                        snippet: chat.title,
                        archived: true,
                    },
                ],
                next_cursor: null,
            });
        }
        if (path !== "/api/chats/" + id) return;
        if (options?.method === "PATCH") {
            const fields: { title?: string; archived?: boolean } = JSON.parse(
                String(options.body)
            );
            chat = {
                ...chat,
                title: fields.title ?? chat.title,
                archived_at:
                    fields.archived === undefined
                        ? chat.archived_at
                        : fields.archived
                          ? "2026-01-01"
                          : null,
                revision: chat.revision + 1,
            };
        }
        if (options?.method === "DELETE")
            return new Response(null, { status: 204 });
        return Response.json(chat);
    });
    render(<Chat initialChatId={id} />);
    await screen.findByRole("heading", { name: saved.title });
    await chooseChatAction(saved.title, "Rename");
    fireEvent.change(screen.getByLabelText("Conversation title"), {
        target: { value: "Project notes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await screen.findByRole("heading", { name: "Project notes" });
    expect(fetcher).toHaveBeenCalledWith(
        "/api/chats/" + id,
        expect.objectContaining({
            headers: expect.objectContaining({ "If-Match": '"1"' }),
        })
    );
    const conversation = within(
        screen.getByRole("region", { name: "Conversation" })
    );
    expect(conversation.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.queryByText("Chat", { exact: true })).toBeNull();
    fireEvent.click(conversation.getByRole("button", { name: "Edit message" }));
    await chooseChatAction("Project notes", "Archive");
    await waitFor(() =>
        expect(
            conversation.queryByRole("button", { name: "Save and generate" })
        ).toBeNull()
    );
    await conversation.findByText("Archived");
    expect(
        conversation.queryByRole("textbox", { name: "Message Xenon" })
    ).toBeNull();
    const sidebar = within(
        screen.getByRole("navigation", { name: "Workspace" })
    );
    expect(sidebar.queryByRole("checkbox")).toBeNull();
    fireEvent.click(
        sidebar.getByRole("button", { name: "Search conversations" })
    );
    const search = within(
        screen.getByRole("dialog", { name: "Search conversations" })
    );
    fireEvent.change(search.getByRole("searchbox"), {
        target: { value: "Project notes" },
    });
    fireEvent.mouseDown(search.getByRole("tab", { name: "Archived" }));
    fireEvent.click(
        within(
            await search.findByRole("list", { name: "Search results" })
        ).getByRole("button")
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(conversation.getByRole("button", { name: "Restore" }));
    await waitFor(() =>
        expect(
            (
                screen.getByRole("textbox", {
                    name: "Message Xenon",
                }) as HTMLTextAreaElement
            ).disabled
        ).toBe(false)
    );
    expect(
        conversation.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Message Xenon",
        }).maxLength
    ).toBe(16000);
    expect(document.activeElement).toBe(screen.getByLabelText("Message Xenon"));
    await chooseChatAction("Project notes", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
        screen.queryByRole("button", { name: "Delete permanently" })
    ).toBeNull();
    await chooseChatAction("Project notes", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() =>
        expect(
            screen.queryByRole("heading", { name: "Project notes" })
        ).toBeNull()
    );
});

test("manages a different sidebar chat without opening it or losing the current draft", async () => {
    let other: SavedChat | null = {
        ...saved,
        id: "other-chat",
        title: "Other chat",
    };
    const fetcher = installFetch((path, options) => {
        if (path === "/api/chats?archive=active")
            return Response.json({
                items: other ? [saved, other] : [saved],
                next_cursor: null,
            });
        if (
            path === "/api/chats/other-chat" &&
            options?.method === "PATCH" &&
            other
        ) {
            other = {
                ...other,
                ...JSON.parse(String(options.body)),
                revision: other.revision + 1,
            };
            return Response.json(other);
        }
        if (path === "/api/chats/other-chat" && options?.method === "DELETE") {
            other = null;
            return new Response(null, { status: 204 });
        }
    });

    render(<Chat initialChatId={id} />);
    await screen.findByRole("heading", { name: saved.title });
    const composer = screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message Xenon",
    });
    fireEvent.change(composer, { target: { value: "Keep this draft" } });
    await chooseChatAction("Other chat", "Rename");
    fireEvent.change(
        screen.getByRole("textbox", { name: "Conversation title" }),
        {
            target: { value: "Renamed chat" },
        }
    );
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await screen.findByRole("button", { name: "Renamed chat" });
    await chooseChatAction("Renamed chat", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() =>
        expect(
            screen.queryByRole("button", { name: "Renamed chat" })
        ).toBeNull()
    );
    expect(
        fetcher.mock.calls.some(
            ([path]) => path === "/api/chats/other-chat/messages"
        )
    ).toBe(false);
    expect(screen.getByRole("heading", { name: saved.title })).toBeTruthy();
    expect(composer.value).toBe("Keep this draft");
});

test("pages the chat list and prepends older conversation messages", async () => {
    installFetch((path) => {
        if (path.includes("cursor=chat-cursor"))
            return Response.json({ items: [saved], next_cursor: null });
        if (path.startsWith("/api/chats?"))
            return Response.json({ items: [], next_cursor: "chat-cursor" });
        if (path.endsWith("cursor=earlier"))
            return page([message(userId, "Earlier question")]);
        if (path.endsWith("/messages"))
            return page(
                [
                    message(assistantId, "Latest reply", {
                        ...run,
                        status: "completed",
                    }),
                ],
                "earlier"
            );
    });
    render(<Chat initialChatId={null} />);
    fireEvent.click(await screen.findByRole("button", { name: "More chats" }));
    fireEvent.click(await screen.findByRole("button", { name: saved.title }));
    await screen.findByText("Latest reply");
    fireEvent.click(
        screen.getByRole("button", { name: "Load earlier messages" })
    );
    await screen.findByText("Earlier question");
    expect(
        within(
            screen.getByRole("list", { name: "Chat messages" })
        ).getAllByRole("listitem")[0].textContent
    ).toContain("Earlier question");
});

test("loads more chats from the history scroller and retries failed pages", async () => {
    const older = { ...saved, id: "older", title: "Older chat" };
    let inView: () => void = () => {};
    let root: Element | Document | null | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
        "IntersectionObserver",
        class {
            constructor(
                callback: IntersectionObserverCallback,
                options: IntersectionObserverInit
            ) {
                root = options.root;
                inView = () =>
                    callback(
                        [{ isIntersecting: true } as IntersectionObserverEntry],
                        this as unknown as IntersectionObserver
                    );
            }
            observe() {}
            disconnect = disconnect;
        }
    );
    let attempts = 0;
    installFetch((path) => {
        if (path.includes("cursor=older")) {
            attempts += 1;
            return attempts === 1
                ? new Response(null, { status: 503 })
                : Response.json({ items: [saved, older], next_cursor: null });
        }
        if (path.startsWith("/api/chats?"))
            return Response.json({ items: [saved], next_cursor: "older" });
    });

    render(<Chat initialChatId={null} profileName="Alice" />);
    const current = await screen.findByRole("button", { name: saved.title });
    const history = screen.getByRole("region", { name: "Recents" });
    expect(root).toBeInstanceOf(HTMLDivElement);
    expect(history.contains(root as HTMLDivElement)).toBe(true);
    act(() => {
        inView();
        inView();
    });
    const retry = await screen.findByRole("button", {
        name: "Retry loading more chats",
    });
    expect(attempts).toBe(1);
    expect(current.isConnected).toBe(true);
    fireEvent.click(retry);
    await screen.findByRole("button", { name: older.title });
    expect(screen.getAllByRole("button", { name: saved.title })).toHaveLength(
        1
    );
    expect(screen.queryByRole("button", { name: "More chats" })).toBeNull();

    const scroller = root as HTMLDivElement;
    scroller.scrollTop = 50;
    fireEvent.scroll(scroller);
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    scroller.scrollTop = 0;
    expect(screen.queryByRole("button", { name: older.title })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(screen.getByRole("button", { name: older.title })).toBeTruthy();
    expect(scroller.scrollTop).toBe(50);
});

test("opens the profile logout menu and returns keyboard focus on Escape", async () => {
    installFetch(() => undefined, []);
    render(
        <>
            <form id="logout" />
            <Chat initialChatId={null} profileName="Alice" />
        </>
    );
    await screen.findByText("No saved conversations yet.");
    const profile = screen.getByRole("button", { name: "User profile: Alice" });
    expect(profile.textContent).toBe("Alice");
    fireEvent.keyDown(profile, { key: "ArrowDown" });
    const logout = await screen.findByRole("menuitem", { name: "Sign out" });
    const settings = screen.getByRole("menuitem", { name: "Settings" });
    await waitFor(() => expect(document.activeElement).toBe(settings));
    fireEvent.keyDown(settings, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(logout));
    expect(document.activeElement).toBe(logout);
    fireEvent.keyDown(logout, { key: "Escape" });
    expect(screen.queryByRole("menuitem", { name: "Sign out" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(profile));
});

test("reloads durable output when the stream ends before a terminal event", async () => {
    const output = stream();
    let interrupted = false;
    installFetch((path) => {
        if (path.endsWith("/runs")) return output.response;
        if (path.endsWith("/messages") && interrupted)
            return page([
                message(assistantId, "Checkpointed", {
                    ...run,
                    status: "interrupted",
                }),
            ]);
    });
    render(<Chat initialChatId={id} />);
    await screen.findByRole("heading", { name: saved.title });
    compose("Hello");
    await act(async () => {
        output.send("accepted", run);
        output.send("delta", { text: "Unsaved" });
    });
    await screen.findByText("Unsaved");
    interrupted = true;
    output.close();
    await screen.findByText("Checkpointed");
    expect(screen.queryByText("Unsaved")).toBeNull();
});

test("parses keepalives, split CRLF and UTF-8 chunks", async () => {
    const bytes = new TextEncoder().encode(
        ': ping\r\n\r\nevent: delta\r\ndata: {"text":"你好"}\r\n\r\n'
    );
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
            controller.close();
        },
    });
    const updates = [];
    for await (const event of readChatEvents(body)) updates.push(event);
    expect(updates).toEqual([{ type: "delta", text: "你好" }]);
});

test("redirects expired sessions to login", async () => {
    installFetch(() => new Response(null, { status: 401 }));
    render(<Chat initialChatId={null} />);
    await waitFor(() =>
        expect(navigate.replace).toHaveBeenCalledWith("/login?expired=1")
    );
});

test("rechecks a generating conversation after refresh and renders the terminal checkpoint", async () => {
    let reads = 0;
    installFetch((path) => {
        if (path.endsWith("/messages")) {
            reads += 1;
            const completed = reads > 1;
            return page([
                message(
                    assistantId,
                    completed ? "Final checkpoint" : "Partial",
                    completed
                        ? {
                              ...run,
                              status: "completed",
                              finish_reason: "length",
                          }
                        : run
                ),
            ]);
        }
    });
    render(<Chat initialChatId={id} />);
    await screen.findByRole("button", { name: "Stop" });
    await screen.findByText("Final checkpoint", {}, { timeout: 3000 });
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
});

test("refreshes stale leaf and title revisions while keeping the draft", async () => {
    let stale = false;
    installFetch((path, options) => {
        if (path.endsWith("/runs")) {
            stale = true;
            return Response.json(
                { detail: "The selected conversation has changed." },
                { status: 409 }
            );
        }
        if (path.endsWith("/messages") && stale)
            return page([
                message(assistantId, "Other tab reply", {
                    ...run,
                    status: "completed",
                }),
            ]);
        if (options?.method === "PATCH")
            return Response.json(
                { detail: "Chat metadata has changed." },
                { status: 412 }
            );
    });
    render(<Chat initialChatId={id} />);
    await screen.findByRole("heading", { name: saved.title });
    compose("Keep this draft");
    await screen.findByText("Other tab reply");
    expect(
        (
            screen.getByRole("textbox", {
                name: "Message Xenon",
            }) as HTMLTextAreaElement
        ).value
    ).toBe("Keep this draft");
    await chooseChatAction(saved.title, "Rename");
    fireEvent.change(screen.getByLabelText("Conversation title"), {
        target: { value: "Pending title" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await screen.findByText("Chat metadata has changed.");
    expect(
        (
            screen.getByRole("textbox", {
                name: "Conversation title",
            }) as HTMLInputElement
        ).value
    ).toBe("Pending title");
});

test.each([
    [
        { ...run, status: "failed", problem: { detail: "Provider failed" } },
        "",
        "Provider failed",
    ],
    [{ ...run, status: "failed" }, "", "The response failed."],
    [
        { ...run, status: "failed" },
        "Partial answer",
        "The text above is still available to copy.",
    ],
    [
        { ...run, status: "completed" },
        "",
        "The model returned an empty response.",
    ],
    [{ ...run, cancellation_requested: true }, "Partial", "Stopping response…"],
] as const)(
    "renders generation state restored from saved history",
    async (generation, text, label) => {
        installFetch((path) => {
            if (path.endsWith("/messages")) {
                const reply = message(assistantId, text, generation);
                return page([text ? reply : { ...reply, content: [] }]);
            }
        });
        render(<Chat initialChatId={id} />);
        await screen.findByText(label);
        if (generation.status === "failed") {
            expect(
                screen.queryAllByRole("button", { name: "Copy message" })
            ).toHaveLength(text ? 1 : 0);
            expect(
                screen.getAllByRole("button", { name: "Regenerate" })
            ).toHaveLength(1);
        }
    }
);

test("rejects malformed SSE data and preserves recoverable error events", async () => {
    const broken = stream();
    broken.send("delta", { text: 7 });
    broken.close();
    if (!broken.response.body) throw new Error("Missing body");
    const result = readChatEvents(broken.response.body);
    await expect(result.next()).rejects.toThrow("Invalid chat response");

    const error = stream();
    error.send("future", {});
    error.send("error", { detail: "Reload the conversation." });
    error.close();
    if (!error.response.body) throw new Error("Missing body");
    const received = readChatEvents(error.response.body);
    await expect(received.next()).resolves.toEqual({
        value: { type: "error", detail: "Reload the conversation." },
        done: false,
    });
    await received.return(undefined);
});

test("preserves older loaded messages when a streamed turn reloads history", async () => {
    const output = stream();
    const earlier = message("msg_older", "Earlier message");
    const latest = message("msg_existing", "Existing message");
    const complete: ChatRun = { ...run, status: "completed" };
    let completed = false;
    installFetch((path) => {
        if (path.endsWith("/runs")) return output.response;
        if (path.endsWith("cursor=older")) return page([earlier]);
        if (path.endsWith("/messages"))
            return page(
                completed
                    ? [
                          latest,
                          message(userId, "A follow-up"),
                          message(assistantId, "Final answer", complete),
                      ]
                    : [latest],
                "older"
            );
    });
    render(<Chat initialChatId={id} />);
    fireEvent.click(
        await screen.findByRole("button", { name: "Load earlier messages" })
    );
    await screen.findByText("Earlier message");
    compose("A follow-up");
    await screen.findByText("Sending message…");
    completed = true;
    await act(async () => {
        output.send("accepted", run);
        output.send("terminal", complete);
        output.close();
    });
    await screen.findByText("Final answer");
    expect(screen.getByText("Earlier message")).toBeTruthy();
    expect(
        screen.queryByRole("button", { name: "Load earlier messages" })
    ).toBeNull();
});

test("switches to a version's saved continuation and keeps the composer draft", async () => {
    const other = "msg_alternate";
    const continuation = "msg_continuation";
    const completed = { ...run, status: "completed" as const };
    const original = {
        ...message(assistantId, "Paris plan", completed),
        versions: { number: 1, total: 2, previous_id: null, next_id: other },
    };
    const alternate = {
        ...message(other, "Rome plan", completed),
        versions: {
            number: 2,
            total: 2,
            previous_id: assistantId,
            next_id: null,
        },
    };
    const fetcher = installFetch((path) => {
        if (path.endsWith("/selection"))
            return Response.json({ ...saved, leaf_id: continuation });
        if (path.endsWith("/messages?leaf_id=" + continuation))
            return page([
                alternate,
                message(continuation, "Saved Rome itinerary", completed),
            ]);
        if (path.endsWith("/messages")) return page([original], "old-path");
    });
    render(<Chat initialChatId={id} />);
    await screen.findByText("Paris plan");
    fireEvent.change(screen.getByRole("textbox", { name: "Message Xenon" }), {
        target: { value: "Keep my draft" },
    });
    expect(
        (
            screen.getByRole("button", {
                name: "Previous version",
            }) as HTMLButtonElement
        ).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next version" }));
    await screen.findByText("Saved Rome itinerary");
    await waitFor(() =>
        expect(document.activeElement).toBe(
            screen.getByRole("group", { name: "Message versions" })
        )
    );
    expect(screen.queryByText("Paris plan")).toBeNull();
    expect(screen.queryByText("Load earlier messages")).toBeNull();
    expect(
        (
            screen.getByRole("textbox", {
                name: "Message Xenon",
            }) as HTMLTextAreaElement
        ).value
    ).toBe("Keep my draft");
    expect(fetcher).toHaveBeenCalledWith(
        "/api/chats/" + id + "/selection",
        expect.objectContaining({
            method: "PUT",
            body: JSON.stringify({
                version_id: other,
                expected_leaf_id: assistantId,
            }),
        })
    );
});

test.each(["regenerate", "edit"] as const)(
    "%s streams on a new path without old follow-ups",
    async (operation) => {
        const output = stream();
        const outputId = "msg_alternate";
        const inputId = operation === "edit" ? "msg_edit" : userId;
        const previous = { ...run, status: "completed" as const };
        const newRun = {
            ...run,
            input_message_id: inputId,
            output_message_id: outputId,
        };
        const question =
            operation === "edit"
                ? "Plan one week in Rome"
                : "Plan a weekend in Rome";
        const oldPath = [
            message(userId, "Plan a weekend in Rome"),
            message(assistantId, "Old reply", previous),
            message("msg_later", "Old follow-up"),
        ];
        let done = false;
        const fetcher = installFetch((path) => {
            if (path.endsWith("/runs")) return output.response;
            if (
                path.includes("leaf_id=") ||
                (path.endsWith("/messages") && done)
            )
                return page([
                    message(inputId, question),
                    message(
                        outputId,
                        "A new reply",
                        done ? { ...newRun, status: "completed" } : newRun
                    ),
                ]);
            if (path.endsWith("/messages")) return page(oldPath);
        });
        render(<Chat initialChatId={id} />);
        await screen.findByText("Old follow-up");
        if (operation === "edit") {
            const original = screen
                .getByText("Plan a weekend in Rome")
                .closest("li");
            if (!original) throw new Error("Original prompt missing");
            fireEvent.click(
                within(original).getByRole("button", { name: "Edit message" })
            );
            expect(
                screen.getByRole<HTMLTextAreaElement>("textbox", {
                    name: "Message Xenon",
                }).disabled
            ).toBe(true);
            fireEvent.change(
                screen.getByRole("textbox", { name: "Edit message" }),
                { target: { value: question } }
            );
            fireEvent.click(
                screen.getByRole("button", { name: "Save and generate" })
            );
        } else {
            fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
        }
        await act(async () => {
            output.send("accepted", newRun);
            output.send("delta", { text: "A new reply" });
        });
        await screen.findByText("A new reply");
        expect(screen.queryByText("Old follow-up")).toBeNull();
        expect(
            fetcher.mock.calls.filter(([path]) => path.includes("/messages"))
        ).toHaveLength(1);
        const body = {
            operation,
            expected_leaf_id: "msg_later",
            target_message_id: operation === "edit" ? userId : assistantId,
            ...(operation === "edit"
                ? { content: [{ type: "text", text: question }] }
                : {}),
        };
        const submitted = fetcher.mock.calls.find(([path]) =>
            path.endsWith("/runs")
        );
        expect(JSON.parse(String(submitted?.[1]?.body))).toEqual(body);
        done = true;
        await act(async () => {
            output.send("terminal", { ...newRun, status: "completed" });
            output.close();
        });
        await waitFor(() =>
            expect(screen.queryByRole("button", { name: "Stop" })).toBeNull()
        );
    }
);

test("search previews an older branch without selecting it and only continues on request", async () => {
    const hit = {
        chat_id: id,
        message_id: userId,
        title: "Rome",
        snippet: "<img> museum tickets",
        archived: false,
    };
    const previewPath = {
        leaf_id: assistantId,
        items: [message(userId, "Museum tickets")],
        next_cursor: "older",
        newer_cursor: "newer",
    };
    const fetcher = installFetch((path, options) => {
        if (path.includes("/search?"))
            return Response.json({ items: [hit], next_cursor: "more" });
        if (path.endsWith("/search-preview") && options?.method === "PUT")
            return Response.json({ ...saved, leaf_id: assistantId });
        if (path.includes("cursor=newer")) {
            return Response.json({
                chat: saved,
                history: {
                    ...previewPath,
                    items: [message(assistantId, "Later on this branch")],
                },
            });
        }
        if (path.includes("/search-preview?")) {
            return Response.json({
                chat: { ...saved, leaf_id: "msg_other" },
                history: previewPath,
            });
        }
    });
    render(<Chat initialChatId={id} />);
    fireEvent.click(
        screen.getByRole("button", { name: "Search conversations" })
    );
    const search = within(
        screen.getByRole("dialog", { name: "Search conversations" })
    );
    const input = search.getByRole("searchbox");
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, {
        target: { value: "museum" },
    });
    const result = within(
        await screen.findByRole("list", { name: "Search results" })
    ).getByRole("button");
    expect(within(result).getByText("<img> museum tickets")).toBeTruthy();
    expect(result.querySelector("img")).toBeNull();
    fireEvent.click(result);
    await screen.findByText("Museum tickets");
    await waitFor(() =>
        expect(document.activeElement?.textContent).toContain("Museum tickets")
    );
    expect(
        fetcher.mock.calls.some(([, options]) => options?.method === "PUT")
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Newer messages" }));
    await screen.findByText("Later on this branch");
    fireEvent.click(screen.getByRole("button", { name: "Back to results" }));
    fireEvent.click(
        within(
            await screen.findByRole("list", { name: "Search results" })
        ).getByRole("button")
    );
    fireEvent.click(
        await screen.findByRole("button", { name: "Continue on this branch" })
    );
    await waitFor(() =>
        expect(
            screen.queryByRole("heading", { name: "Search conversations" })
        ).toBeNull()
    );
    expect(fetcher).toHaveBeenCalledWith(
        "/api/chats/" + id + "/search-preview",
        expect.objectContaining({
            method: "PUT",
            body: JSON.stringify({
                match_id: userId,
                leaf_id: assistantId,
                expected_leaf_id: "msg_other",
            }),
        })
    );
});

test("shows recent chats immediately and retains them while Archive loads", async () => {
    const archived = {
        ...saved,
        id: "archived-chat",
        title: "Older project",
        archived_at: "2026-01-01",
    };
    let resolveArchive!: (response: Response) => void;
    const archiveResponse = new Promise<Response>((resolve) => {
        resolveArchive = resolve;
    });
    const fetcher = installFetch((path) => {
        if (path === "/api/chats?archive=archived") return archiveResponse;
    });

    render(<Chat initialChatId={null} />);
    await screen.findByRole("button", { name: saved.title });
    fireEvent.click(
        screen.getByRole("button", { name: "Search conversations" })
    );
    const overlay = screen.getByRole("dialog", {
        name: "Search conversations",
    });
    const search = within(overlay);
    const recent = search.getByRole("list", { name: "Recent conversations" });
    expect(
        within(recent).getByRole("button", { name: saved.title })
    ).toBeTruthy();
    expect(
        fetcher.mock.calls.filter(([path]) => path.startsWith("/api/chats?"))
    ).toHaveLength(1);

    const archive = search.getByRole("tab", {
        name: "Archived",
    });
    fireEvent.mouseDown(archive);
    expect(
        within(
            search.getByRole("list", { name: "Recent conversations" })
        ).getByRole("button", { name: saved.title })
    ).toBeTruthy();
    await act(async () => {
        resolveArchive(Response.json({ items: [archived], next_cursor: null }));
    });
    const archivedRow = await search.findByRole("button", {
        name: /Older project/,
    });
    expect(within(archivedRow).getByText("Archived")).toBeTruthy();
    expect(search.queryByRole("button", { name: saved.title })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Search conversations" })).toBe(
        overlay
    );

    fireEvent.mouseDown(search.getByRole("tab", { name: "Active" }));
    expect(search.queryByRole("button", { name: /Older project/ })).toBeNull();
    expect(search.getByRole("button", { name: saved.title })).toBeTruthy();
});

test("debounces typed queries and restores recent conversations when cleared", async () => {
    const searchTerms: string[] = [];
    installFetch((path) => {
        if (!path.includes("/search?")) return;
        const params = new URL(path, "http://localhost").searchParams;
        expect(params.get("prefix")).toBe("true");
        searchTerms.push(params.get("q") ?? "");
        return Response.json({
            items: [
                {
                    chat_id: id,
                    message_id: null,
                    title: "Rome itinerary",
                    snippet: "Rome itinerary",
                    archived: false,
                },
            ],
            next_cursor: null,
        });
    });
    render(<Chat initialChatId={null} />);
    await screen.findByRole("button", { name: saved.title });
    fireEvent.click(
        screen.getByRole("button", { name: "Search conversations" })
    );
    const search = within(
        screen.getByRole("dialog", { name: "Search conversations" })
    );
    const input = search.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "Ro" } });
    fireEvent.change(input, { target: { value: "Rome" } });
    expect(searchTerms).toEqual([]);
    await search.findByRole("button", { name: "Rome itinerary" });
    expect(searchTerms).toEqual(["Rome"]);

    fireEvent.change(input, { target: { value: "another query" } });
    fireEvent.click(search.getByRole("button", { name: "Clear search" }));
    expect((input as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(search.getByRole("button", { name: saved.title })).toBeTruthy();
    expect(search.queryByRole("button", { name: "Rome itinerary" })).toBeNull();
});

test("searches only archived chats when requested and opens a title hit", async () => {
    const hit = {
        chat_id: id,
        message_id: null,
        title: "Archived Rome",
        snippet: "Archived Rome",
        archived: true,
    };
    const fetcher = installFetch((path) => {
        if (!path.includes("/search?")) return;
        const params = new URL(path, "http://localhost").searchParams;
        const included = params.get("archive") === "archived";
        return Response.json({
            items: included && params.has("cursor") ? [hit] : [],
            next_cursor: included && !params.has("cursor") ? "next" : null,
        });
    });
    render(<Chat initialChatId={null} />);
    fireEvent.click(
        screen.getByRole("button", { name: "Search conversations" })
    );
    fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "Rome" },
    });
    await screen.findByText("No conversations found");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Archived" }));
    fireEvent.click(
        await screen.findByRole("button", { name: "More results" })
    );
    fireEvent.click(
        within(
            await screen.findByRole("list", { name: "Search results" })
        ).getByRole("button")
    );
    await screen.findByRole("heading", { name: saved.title });
    expect(
        fetcher.mock.calls.some(([path]) => path.includes("search-preview"))
    ).toBe(false);
});

test("returns focus to the header menu after cancelling a rename", async () => {
    installFetch(() => undefined);
    render(<Chat initialChatId={id} />);
    const trigger = await screen.findByRole("button", {
        name: "Manage conversation",
    });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const title = await screen.findByLabelText("Conversation title");
    expect(document.activeElement).toBe(title);
    fireEvent.keyDown(title, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("mounts a limited composer when a model becomes active after setup", async () => {
    let active = false;
    installFetch((path) =>
        path === "/api/llm/configurations"
            ? Response.json([])
            : !active && path === "/api/llm/active"
              ? Response.json({ configuration: null, switching_blocked: false })
              : undefined
    );
    render(<Chat initialChatId={null} />);
    await screen.findByText("Connect a model");
    expect(
        screen
            .getByRole("link", { name: "Add configuration" })
            .getAttribute("href")
    ).toBe("/dashboard/settings/llm-configurations");
    expect(screen.queryByLabelText("Message Xenon")).toBeNull();
    active = true;
    fireEvent(window, new Event("focus"));
    expect(
        (
            await screen.findByRole<HTMLTextAreaElement>("textbox", {
                name: "Message Xenon",
            })
        ).maxLength
    ).toBe(16000);
});
test("blocks submission without an active model and preserves the draft limit", async () => {
    installFetch((path) =>
        path === "/api/llm/active"
            ? Response.json({ configuration: null, switching_blocked: false })
            : undefined
    );
    render(<Chat initialChatId={null} />);
    await screen.findByText("Choose a model to send messages.");
    const input = screen.getByLabelText("Message Xenon");
    fireEvent.change(input, { target: { value: "unsent" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Send message" })
            .disabled
    ).toBe(true);
    expect(fetch).not.toHaveBeenCalledWith("/api/chats", expect.anything());
    expect(
        screen.getByLabelText<HTMLTextAreaElement>("Message Xenon").maxLength
    ).toBe(16000);
});

test("failed searches replace stale rows and retry the same query", async () => {
    let tries = 0;
    installFetch((path) => {
        if (!path.includes("/search?")) return;
        expect(new URL(path, "http://localhost").searchParams.get("q")).toBe(
            "missing"
        );
        return ++tries === 1
            ? Response.json({ detail: "Unavailable" }, { status: 503 })
            : Response.json({ items: [], next_cursor: null });
    });
    render(<Chat initialChatId={null} />);
    await screen.findByRole("button", { name: saved.title });
    fireEvent.click(
        screen.getByRole("button", { name: "Search conversations" })
    );
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("searchbox"), {
        target: { value: "missing" },
    });
    await dialog.findByText("Couldn’t load results");
    expect(dialog.queryByText(saved.title)).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    await dialog.findByText("No conversations found");
    expect(tries).toBe(2);
});

test("returning from Settings replays the original key and leaf even if history advanced", async () => {
    const requests: RequestInit[] = [];
    const complete: ChatRun = { ...run, status: "completed" };
    installFetch((path, init) => {
        if (path.endsWith("/messages") && requests.length)
            return page([
                message(userId, "Hello"),
                message(assistantId, "Saved", complete),
            ]);
        if (path.endsWith("/runs") && init) {
            requests.push(init);
            return requests.length === 1
                ? new Response(null, { status: 503 })
                : Response.json(complete);
        }
    });
    const chat = (
        <DraftProvider>
            <Chat initialChatId={id} />
        </DraftProvider>
    );
    const view = render(chat);
    await screen.findByRole("heading", { name: saved.title });
    compose("Hello");
    await screen.findByRole("button", { name: "Retry send" });
    view.rerender(<DraftProvider>Settings</DraftProvider>);
    view.rerender(chat);
    await screen.findByText("Saved");
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry send" }));
    await screen.findByRole("button", { name: "Send message" });
    expect(requests).toHaveLength(2);
    expect(requests[1].body).toBe(requests[0].body);
    const keys = requests.map((r) =>
        new Headers(r.headers).get("Idempotency-Key")
    );
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
});
test("cancelling an unconfirmed edit discards its retry but keeps the separate composer draft", async () => {
    installFetch((path) => {
        if (path.endsWith("/messages"))
            return page([message(userId, "Original")]);
        if (path.endsWith("/runs")) return new Response(null, { status: 503 });
    });
    render(<Chat initialChatId={id} />);
    await screen.findByText("Original");
    fireEvent.change(screen.getByRole("textbox", { name: "Message Xenon" }), {
        target: { value: "Other" },
    });
    fireEvent.click(
        await screen.findByRole("button", { name: "Edit message" })
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Edit message" }), {
        target: { value: "Changed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save and generate" }));
    await screen.findByRole("button", { name: "Retry send" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Retry send" })).toBeNull();
    expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Message Xenon",
        }).value
    ).toBe("Other");
    expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Message Xenon",
        }).disabled
    ).toBe(false);
});

test("returns keyboard focus to the edit action and to the draft after a failed send", async () => {
    installFetch((path) => {
        if (path.endsWith("/messages"))
            return page([message(userId, "Original")]);
        if (path.endsWith("/runs")) return new Response(null, { status: 503 });
    });
    render(<Chat initialChatId={id} />);
    fireEvent.click(
        await screen.findByRole("button", { name: "Edit message" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit message" })
    );
    compose("retry this");
    expect(await screen.findByRole("button", { name: "Retry send" })).toBe(
        document.activeElement
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Message Xenon"));
});

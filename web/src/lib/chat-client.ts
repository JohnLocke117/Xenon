/** Validate the conversation and streaming data received from the chat API. */

export type SavedChat = {
    id: string;
    title: string;
    leaf_id: string | null;
    project_id?: string | null;
    archived_at: string | null;
    revision: number;
};

const statuses = [
    "pending",
    "running",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
] as const;

export type ChatRun = {
    id: string;
    input_message_id: string;
    output_message_id: string;
    status: (typeof statuses)[number];
    cancellation_requested: boolean;
    finish_reason: string | null;
    problem: { detail: string } | null;
};

export type ChatPart = { type: "text" | "markdown"; text: string };

type MessageVersions = {
    number: number;
    total: number;
    previous_id: string | null;
    next_id: string | null;
};

export type ChatMessage = {
    id: string;
    role: "user" | "assistant";
    content: ChatPart[];
    run: ChatRun | null;
    versions?: MessageVersions;
};

export type ChatHistory = {
    leaf_id: string | null;
    items: ChatMessage[];
    next_cursor: string | null;
    newer_cursor?: string | null;
};

type ChatEvent =
    | { type: "accepted" | "terminal"; run: ChatRun }
    | { type: "delta"; text: string }
    | { type: "error"; detail: string };

function record(value: unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error("Invalid chat response.");
    return value as Record<string, unknown>;
}

function string(value: unknown): string {
    if (typeof value !== "string") throw new Error("Invalid chat response.");
    return value;
}

function optionalString(value: unknown): string | null {
    return value === null ? null : string(value);
}

export function readChat(value: unknown): SavedChat {
    const data = record(value);
    if (typeof data.revision !== "number")
        throw new Error("Invalid chat revision.");
    return {
        id: string(data.id),
        title: string(data.title),
        leaf_id: optionalString(data.leaf_id),
        ...(data.project_id !== undefined
            ? { project_id: optionalString(data.project_id) }
            : {}),
        archived_at: optionalString(data.archived_at),
        revision: data.revision,
    };
}

export function readRun(value: unknown): ChatRun {
    const data = record(value);
    const status = statuses.find((item) => item === data.status);
    if (!status || typeof data.cancellation_requested !== "boolean")
        throw new Error("Invalid generation status.");
    return {
        id: string(data.id),
        input_message_id: string(data.input_message_id),
        output_message_id: string(data.output_message_id),
        status,
        cancellation_requested: data.cancellation_requested,
        finish_reason: optionalString(data.finish_reason),
        problem:
            data.problem === null
                ? null
                : { detail: string(record(data.problem).detail) },
    };
}

function readPart(value: unknown): ChatPart {
    const data = record(value);
    if (data.type !== "text" && data.type !== "markdown")
        throw new Error("Unsupported chat content.");
    return { type: data.type, text: string(data.text) };
}

function readVersions(value: unknown): MessageVersions | undefined {
    if (value == null) return undefined;
    const data = record(value);
    const { number, total } = data;
    if (
        typeof number !== "number" ||
        typeof total !== "number" ||
        !Number.isInteger(number) ||
        !Number.isInteger(total) ||
        number < 1 ||
        total < 2 ||
        number > total
    )
        throw new Error("Invalid message version.");
    return {
        number,
        total,
        previous_id: optionalString(data.previous_id),
        next_id: optionalString(data.next_id),
    };
}

function readMessage(value: unknown): ChatMessage {
    const data = record(value);
    if (
        (data.role !== "user" && data.role !== "assistant") ||
        !Array.isArray(data.content)
    )
        throw new Error("Invalid chat message.");
    return {
        id: string(data.id),
        role: data.role,
        content: data.content.map(readPart),
        run: data.run === null ? null : readRun(data.run),
        versions: readVersions(data.versions),
    };
}

export function readChatList(value: unknown) {
    const data = record(value);
    if (!Array.isArray(data.items)) throw new Error("Invalid chat list.");
    return {
        items: data.items.map(readChat),
        next_cursor: optionalString(data.next_cursor),
    };
}

export function readHistory(value: unknown): ChatHistory {
    const data = record(value);
    if (!Array.isArray(data.items)) throw new Error("Invalid chat history.");
    return {
        leaf_id: optionalString(data.leaf_id),
        items: data.items.map(readMessage),
        next_cursor: optionalString(data.next_cursor),
        newer_cursor: optionalString(data.newer_cursor ?? null),
    };
}

export type SearchHit = {
    chat_id: string;
    message_id: string | null;
    title: string;
    snippet: string;
    archived: boolean;
};

export function readSearchPage(value: unknown) {
    const data = record(value);
    if (!Array.isArray(data.items)) throw new Error("Invalid search results.");
    const items: SearchHit[] = data.items.map((item: unknown) => {
        const hit = record(item);
        if (typeof hit.archived !== "boolean")
            throw new Error("Invalid search result.");
        return {
            chat_id: string(hit.chat_id),
            message_id: optionalString(hit.message_id),
            title: string(hit.title),
            snippet: string(hit.snippet),
            archived: hit.archived,
        };
    });
    return { items, next_cursor: optionalString(data.next_cursor) };
}

export function readSearchPreview(value: unknown) {
    const data = record(value);
    return { chat: readChat(data.chat), history: readHistory(data.history) };
}

export function isActive(run: ChatRun | null | undefined) {
    return run?.status === "pending" || run?.status === "running";
}

export class ChatHttpError extends Error {
    constructor(
        readonly status: number,
        readonly code: string | undefined,
        detail: string
    ) {
        super(detail);
    }
}

export async function requireChatResponse(response: Response) {
    if (response.ok) return response;
    const value: unknown = await response.json().catch(() => null);
    const problem =
        typeof value === "object" && value !== null && !Array.isArray(value)
            ? record(value)
            : {};
    throw new ChatHttpError(
        response.status,
        typeof problem.code === "string" ? problem.code : undefined,
        typeof problem.detail === "string"
            ? problem.detail
            : "Chat is unavailable."
    );
}

function readEvent(type: string, json: string): ChatEvent | undefined {
    const data: unknown = JSON.parse(json);
    if (type === "accepted" || type === "terminal")
        return { type, run: readRun(data) };
    if (type === "delta") return { type, text: string(record(data).text) };
    if (type === "error") return { type, detail: string(record(data).detail) };
}

export async function* readChatEvents(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let event = "";
    let data: string[] = [];

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            pending += decoder.decode(value, { stream: true });
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const raw of lines) {
                const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
                if (!line) {
                    if (data.length) {
                        const update = readEvent(event, data.join("\n"));
                        if (update) yield update;
                    }
                    event = "";
                    data = [];
                } else if (line.startsWith("event:")) {
                    event = line.slice(6).trimStart();
                } else if (line.startsWith("data:")) {
                    data.push(line.slice(5).replace(/^ /, ""));
                }
            }
        }
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

/** Send a same-origin chat request, preserving typed errors for recovery. */
export async function chatFetch(path: string, init?: RequestInit) {
    return requireChatResponse(await fetch("/api/chats" + path, init));
}

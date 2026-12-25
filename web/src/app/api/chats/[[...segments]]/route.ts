import { chatRequest } from "@/lib/backend";
import { config } from "@/lib/config";

type Context = { params: Promise<{ segments?: string[] }> };
const chatId = /^chat_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/;
const runId = /^run_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/;
const requestHeaders = ["Idempotency-Key", "If-Match"];
const responseHeaders = [
    "Content-Type",
    "ETag",
    "Location",
    "X-Accel-Buffering",
];

// A 16,000-character prompt fits even if JSON escapes every character.
const MAX_CHAT_BODY_BYTES = 128 * 1024;

function problem(
    status: number,
    code: string,
    detail: string,
    headers?: HeadersInit
) {
    const responseHeaders = new Headers(headers);
    responseHeaders.set("Content-Type", "application/problem+json");
    responseHeaders.set("Cache-Control", "no-store");
    return Response.json(
        { title: detail, status, code, detail },
        {
            status,
            headers: responseHeaders,
        }
    );
}

async function readChatBody(request: Request): Promise<string | null> {
    if (Number(request.headers.get("Content-Length")) > MAX_CHAT_BODY_BYTES)
        return null;
    if (!request.body) return "";
    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const parts: string[] = [];
    let bytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                parts.push(decoder.decode());
                return parts.join("");
            }
            bytes += value.byteLength;
            if (bytes > MAX_CHAT_BODY_BYTES) {
                await reader.cancel().catch(() => undefined);
                return null;
            }
            parts.push(decoder.decode(value, { stream: true }));
        }
    } finally {
        reader.releaseLock();
    }
}

function allowedMethods(segments: string[]) {
    const [chat, resource, run, action] = segments;
    if (!chat) return ["GET", "POST"];
    if (chat === "search" && segments.length === 1) return ["GET"];
    if (!chatId.test(chat)) return [];
    if (segments.length === 1) return ["GET", "PATCH", "DELETE"];
    if (segments.length === 2 && resource === "messages") return ["GET"];
    if (segments.length === 2 && resource === "search-preview")
        return ["GET", "PUT"];
    if (segments.length === 2 && resource === "runs") return ["POST"];
    if (segments.length === 2 && resource === "selection") return ["PUT"];
    if (resource !== "runs" || !run || !runId.test(run)) return [];
    if (segments.length === 3) return ["GET"];
    if (segments.length === 4 && action === "cancellation") return ["PUT"];
    return [];
}

async function proxy(request: Request, context: Context) {
    const { segments = [] } = await context.params;
    const method = request.method;
    const methods = allowedMethods(segments);
    if (!methods.length)
        return problem(404, "chat_route_not_found", "Chat route not found.");
    if (!methods.includes(method))
        return problem(405, "method_not_allowed", "Method not allowed.", {
            Allow: methods.join(", "),
        });

    const hasBody =
        method === "POST" ||
        method === "PATCH" ||
        (method === "PUT" &&
            ["selection", "search-preview"].includes(segments[1]));
    if (
        method !== "GET" &&
        request.headers.get("origin") !== new URL(config().web.url).origin
    ) {
        return problem(
            403,
            "invalid_origin",
            "Chat mutations must come from Xenon."
        );
    }
    if (
        hasBody &&
        request.headers
            .get("content-type")
            ?.split(";")[0]
            .trim()
            .toLowerCase() !== "application/json"
    ) {
        return problem(
            415,
            "unsupported_content_type",
            "Send chat data as JSON."
        );
    }

    let body: string | undefined;
    if (hasBody) {
        try {
            const content = await readChatBody(request);
            if (content === null)
                return problem(
                    413,
                    "chat_body_too_large",
                    "The chat request is too large."
                );
            body = content;
        } catch {
            return problem(
                400,
                "invalid_chat_body",
                "The chat request body could not be read."
            );
        }
    }

    try {
        const headers: Record<string, string> = {};
        for (const name of requestHeaders) {
            const value = request.headers.get(name);
            if (value !== null) headers[name] = value;
        }
        const path = segments.length ? "/" + segments.join("/") : "";
        const upstream = await chatRequest({
            path: path + new URL(request.url).search,
            method,
            body,
            headers,
            signal: request.signal,
            stream: method === "POST" && segments[1] === "runs",
        });

        const output = new Headers({ "Cache-Control": "no-store" });
        for (const name of responseHeaders) {
            const value = upstream.headers.get(name);
            if (value !== null) output.set(name, value);
        }
        const location = output.get("Location");
        if (location?.startsWith("/api/v1/chats"))
            output.set(
                "Location",
                location.replace("/api/v1/chats", "/api/chats")
            );
        return new Response(upstream.body, {
            status: upstream.status,
            headers: output,
        });
    } catch {
        return problem(
            502,
            "chat_proxy_unavailable",
            "The chat service could not be reached."
        );
    }
}

export {
    proxy as GET,
    proxy as POST,
    proxy as PATCH,
    proxy as DELETE,
    proxy as PUT,
};

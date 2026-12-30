import { llmRequest } from "@/lib/backend";
import { config } from "@/lib/config";
import { readBoundedBody } from "@/lib/request-body";

type Context = { params: Promise<{ segments?: string[] }> };
const configId = /^llmc_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/;

function methods(segments: string[]) {
    const [resource, id, action] = segments;
    if (segments.length === 1) {
        if (resource === "providers") return ["GET"];
        if (resource === "active" || resource === "instructions")
            return ["GET", "PUT"];
        if (resource === "configurations") return ["GET", "POST"];
        if (resource === "test-connection") return ["POST"];
    }
    if (resource === "models" && ["openrouter", "mock"].includes(id)) {
        if (
            segments.length === 2 ||
            (segments.length === 3 && action === "detail")
        )
            return ["GET"];
    }
    if (resource === "configurations" && configId.test(id)) {
        if (segments.length === 2) return ["GET", "PATCH", "DELETE"];
        if (segments.length === 3 && action === "credential") return ["PUT"];
    }
    return [];
}

function problem(
    status: number,
    detail: string,
    headers?: Record<string, string>
) {
    return Response.json(
        { detail, status },
        {
            status,
            headers: {
                ...headers,
                "Cache-Control": "no-store",
                "Content-Type": "application/problem+json",
            },
        }
    );
}

async function proxy(request: Request, context: Context) {
    const { segments = [] } = await context.params;
    const allowed = methods(segments);
    if (!allowed.length) return problem(404, "LLM settings route not found.");
    const method = request.method;
    if (!allowed.includes(method))
        return problem(405, "Method not allowed.", {
            Allow: allowed.join(", "),
        });
    if (
        method !== "GET" &&
        request.headers.get("origin") !== new URL(config().web.url).origin
    )
        return problem(403, "Settings changes must come from Xenon.");

    let body: string | undefined;
    if (method !== "GET" && method !== "DELETE") {
        if (
            request.headers
                .get("content-type")
                ?.split(";")[0]
                .trim()
                .toLowerCase() !== "application/json"
        )
            return problem(415, "Send settings as JSON.");
        try {
            const content = await readBoundedBody(
                request,
                (segments[0] === "instructions" ? 32 : 16) * 1024
            );
            if (content === null)
                return problem(413, "The settings request is too large.");
            body = content;
        } catch {
            return problem(400, "The settings request body could not be read.");
        }
    }

    try {
        const upstream = await llmRequest(
            segments.join("/") + new URL(request.url).search,
            method,
            body,
            request.signal
        );
        const headers = new Headers({ "Cache-Control": "no-store" });
        const contentType = upstream.headers.get("Content-Type");
        if (contentType) headers.set("Content-Type", contentType);
        return new Response(upstream.body, {
            status: upstream.status,
            headers,
        });
    } catch {
        return problem(502, "LLM settings are temporarily unavailable.");
    }
}

export {
    proxy as GET,
    proxy as POST,
    proxy as PATCH,
    proxy as PUT,
    proxy as DELETE,
};

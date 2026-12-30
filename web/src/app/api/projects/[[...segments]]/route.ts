import { chatRequest } from "@/lib/backend";
import { config } from "@/lib/config";
import { readBoundedBody } from "@/lib/request-body";

type Context = { params: Promise<{ segments?: string[] }> };
const projectId = /^proj_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/;

function problem(status: number, detail: string, headers?: HeadersInit) {
    const output = new Headers(headers);
    output.set("Content-Type", "application/problem+json");
    output.set("Cache-Control", "no-store");
    return Response.json({ status, detail }, { status, headers: output });
}

async function proxy(request: Request, context: Context) {
    const { segments = [] } = await context.params;
    const [id] = segments;
    if (segments.length > 1 || (segments.length === 1 && !projectId.test(id)))
        return problem(404, "Project route not found.");

    const method = request.method;
    const allowed = id ? ["GET", "PATCH", "DELETE"] : ["GET", "POST"];
    if (!allowed.includes(method))
        return problem(405, "Method not allowed.", {
            Allow: allowed.join(", "),
        });
    if (
        method !== "GET" &&
        request.headers.get("origin") !== new URL(config().web.url).origin
    )
        return problem(403, "Project changes must come from Xenon.");

    let body: string | undefined;
    if (method === "POST" || method === "PATCH") {
        if (
            request.headers
                .get("content-type")
                ?.split(";")[0]
                .trim()
                .toLowerCase() !== "application/json"
        )
            return problem(415, "Send project settings as JSON.");
        try {
            const content = await readBoundedBody(request, 32 * 1024);
            if (content === null)
                return problem(413, "Project settings are too large.");
            body = content;
        } catch {
            return problem(400, "Project settings could not be read.");
        }
    }

    try {
        const upstream = await chatRequest(
            {
                path: (id ? "/" + id : "") + new URL(request.url).search,
                method,
                body,
                headers: {},
                signal: request.signal,
                stream: false,
            },
            "projects"
        );
        const headers = new Headers({ "Cache-Control": "no-store" });
        const contentType = upstream.headers.get("Content-Type");
        if (contentType) headers.set("Content-Type", contentType);
        const location = upstream.headers.get("Location");
        if (location?.startsWith("/api/v1/projects/"))
            headers.set(
                "Location",
                location.replace("/api/v1/projects", "/api/projects")
            );
        return new Response(upstream.body, {
            status: upstream.status,
            headers,
        });
    } catch {
        return problem(502, "Projects are temporarily unavailable.");
    }
}

export { proxy as GET, proxy as POST, proxy as PATCH, proxy as DELETE };

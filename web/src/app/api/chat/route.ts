import { chatRequest } from "@/lib/backend";
import { config } from "@/lib/config";

export async function POST(request: Request) {
    if (
        request.headers.get("origin") !== new URL(config().web.url).origin ||
        !request.headers.get("content-type")?.startsWith("application/json")
    ) {
        return new Response(null, { status: 403 });
    }

    try {
        const upstream = await chatRequest(
            await request.text(),
            request.signal
        );
        const headers = new Headers({ "Cache-Control": "no-store" });
        const contentType = upstream.headers.get("content-type");
        if (contentType) headers.set("Content-Type", contentType);
        return new Response(upstream.body, {
            status: upstream.status,
            headers,
        });
    } catch {
        return new Response(null, { status: 502 });
    }
}

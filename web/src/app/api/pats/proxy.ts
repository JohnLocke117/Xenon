import { patRequest } from "@/lib/backend";
import { config } from "@/lib/config";

export function isPATMutation(request: Request) {
    return (
        request.headers.get("origin") === new URL(config().web.url).origin &&
        request.headers.get("x-xenon-pat") === "1"
    );
}

export async function proxyPAT(operation: Parameters<typeof patRequest>[0]) {
    const headers = new Headers({ "Cache-Control": "no-store" });
    try {
        const { response } = await patRequest(operation);
        const type = response.headers.get("Content-Type");
        if (type) headers.set("Content-Type", type);
        return new Response(response.body, {
            status: response.status,
            headers,
        });
    } catch {
        return new Response(null, { status: 502, headers });
    }
}

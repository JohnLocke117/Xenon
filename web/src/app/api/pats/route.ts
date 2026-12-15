import { isPATMutation, proxyPAT } from "./proxy";

export function GET() {
    return proxyPAT({ method: "GET" });
}

export async function POST(request: Request) {
    if (!isPATMutation(request)) return new Response(null, { status: 403 });
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return new Response(null, { status: 400 });
    }
    return proxyPAT({ method: "POST", body: JSON.stringify(body) });
}

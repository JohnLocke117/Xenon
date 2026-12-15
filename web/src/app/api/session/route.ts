import { sessionId } from "@/lib/backend";
import { config } from "@/lib/config";
import { resolveSession } from "@/lib/store";

async function check(activity: boolean) {
    const id = await sessionId();
    const result =
        id && (await resolveSession(id, activity ? "activity" : "read"));
    return Response.json(
        { deadline: result ? result.deadline : 0 },
        { status: result ? 200 : 401, headers: { "Cache-Control": "no-store" } }
    );
}
export async function GET() {
    return check(false);
}
export async function POST(request: Request) {
    if (
        request.headers.get("origin") !== config().web.url ||
        request.headers.get("x-xenon-activity") !== "1"
    )
        return new Response(null, { status: 403 });
    return check(true);
}

import { beforeEach, expect, test, vi } from "vitest";
import * as session from "@/app/api/session/route";
import * as pats from "@/app/api/pats/route";
import { DELETE } from "@/app/api/pats/[token_id]/route";
import { patRequest, sessionId } from "@/lib/backend";
import { resolveSession } from "@/lib/store";

vi.mock("@/lib/backend", () => ({ sessionId: vi.fn(), patRequest: vi.fn() }));
vi.mock("@/lib/store", () => ({ resolveSession: vi.fn() }));
vi.mock("@/lib/config", () => ({
    config: () => ({ web: { url: "http://localhost:3000" } }),
}));

beforeEach(() => vi.resetAllMocks());

function mutation(path: string, method: string, body?: string) {
    return new Request("http://localhost:3000" + path, {
        method,
        body,
        headers: {
            origin: "http://localhost:3000",
            "X-Xenon-PAT": "1",
            "X-Xenon-Activity": "1",
        },
    });
}

test("session polls do not count as activity, and expired sessions are not cacheable", async () => {
    expect((await session.GET()).status).toBe(401);
    vi.mocked(sessionId).mockResolvedValue("session");
    vi.mocked(resolveSession).mockResolvedValue({
        access: "access",
        deadline: 123,
    });
    const response = await session.GET();
    expect(await response.json()).toEqual({ deadline: 123 });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(resolveSession).toHaveBeenLastCalledWith("session", "read");
    expect(
        (await session.POST(new Request("http://localhost:3000"))).status
    ).toBe(403);
    expect((await session.POST(mutation("/api/session", "POST"))).status).toBe(
        200
    );
    expect(resolveSession).toHaveBeenLastCalledWith("session", "activity");
});

test("PAT mutations require origin and marker and reject malformed JSON", async () => {
    expect((await pats.POST(new Request("http://localhost:3000"))).status).toBe(
        403
    );
    expect((await pats.POST(mutation("/api/pats", "POST", "{"))).status).toBe(
        400
    );
    expect(patRequest).not.toHaveBeenCalled();
    vi.mocked(patRequest).mockResolvedValue({
        response: Response.json({ token: "one-time" }, { status: 201 }),
        deadline: 100,
    });
    const response = await pats.POST(
        mutation("/api/pats", "POST", '{"name":"Laptop"}')
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ token: "one-time" });
    expect(patRequest).toHaveBeenCalledWith({
        method: "POST",
        body: '{"name":"Laptop"}',
    });
});

test("PAT proxy preserves revocation status and handles upstream failures", async () => {
    const params = Promise.resolve({ token_id: "pat_id" });
    expect(
        (await DELETE(new Request("http://localhost:3000"), { params })).status
    ).toBe(403);
    vi.mocked(patRequest).mockResolvedValue({
        response: new Response(null, { status: 204 }),
        deadline: 100,
    });
    expect(
        (await DELETE(mutation("/api/pats/pat_id", "DELETE"), { params }))
            .status
    ).toBe(204);
    expect(patRequest).toHaveBeenCalledWith({
        method: "DELETE",
        tokenId: "pat_id",
    });
    vi.mocked(patRequest).mockRejectedValue(new Error("offline"));
    expect((await pats.GET()).status).toBe(502);
});

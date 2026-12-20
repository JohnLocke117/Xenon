import { beforeEach, expect, test, vi } from "vitest";
import * as chatRoutes from "@/app/api/chats/[[...segments]]/route";
import * as session from "@/app/api/session/route";
import * as pats from "@/app/api/pats/route";
import { DELETE } from "@/app/api/pats/[token_id]/route";
import { chatRequest, patRequest, sessionId } from "@/lib/backend";
import { resolveSession } from "@/lib/store";

vi.mock("@/lib/backend", () => ({
    sessionId: vi.fn(),
    patRequest: vi.fn(),
    chatRequest: vi.fn(),
}));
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

test("chat proxy enforces same-origin mutations and forwards SSE and consistency headers", async () => {
    const chat = "chat_01988150ab0070008000000000000001";
    const params = Promise.resolve({ segments: [chat, "runs"] });
    const request = new Request(
        "http://localhost:3000/api/chats/" + chat + "/runs",
        {
            method: "POST",
            body: "{}",
            headers: {
                Origin: "http://localhost:3000",
                "Content-Type": "application/json",
                "Idempotency-Key": "one",
                "If-Match": '"1"',
            },
        }
    );
    vi.mocked(chatRequest).mockResolvedValueOnce(
        new Response("event: delta\ndata: {}\n\n", {
            headers: {
                "Content-Type": "text/event-stream",
                "X-Accel-Buffering": "no",
                ETag: '"2"',
            },
        })
    );
    const response = await chatRoutes.POST(request, { params });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");
    expect(response.headers.get("ETag")).toBe('"2"');
    expect(await response.text()).toContain("event: delta");
    expect(chatRequest).toHaveBeenCalledWith(
        expect.objectContaining({
            path: "/" + chat + "/runs",
            headers: { "Idempotency-Key": "one", "If-Match": '"1"' },
            stream: true,
        })
    );
    expect(
        (
            await chatRoutes.POST(
                new Request("http://localhost:3000", { method: "POST" }),
                { params }
            )
        ).status
    ).toBe(403);
    expect(
        (await chatRoutes.GET(new Request("http://localhost:3000"), { params }))
            .status
    ).toBe(405);
    expect(
        (
            await chatRoutes.GET(new Request("http://localhost:3000"), {
                params: Promise.resolve({ segments: ["../users"] }),
            })
        ).status
    ).toBe(404);
});

test("chat proxy routes saved chat operations and handles upstream failures", async () => {
    const chat = "chat_01988150ab0070008000000000000001";
    const run = "run_01988150ab0070008000000000000004";
    const url = "http://localhost:3000";
    const origin = { Origin: url };
    const request = (method: string, headers?: HeadersInit, body?: string) =>
        new Request(url, { method, headers, body });
    const ctx = (...segments: string[]) => ({
        params: Promise.resolve({ segments }),
    });
    vi.mocked(chatRequest)
        .mockResolvedValueOnce(
            new Response(null, {
                status: 201,
                headers: { Location: "/api/v1/chats/" + chat },
            })
        )
        .mockResolvedValueOnce(Response.json({ items: [] }))
        .mockResolvedValueOnce(Response.json({ status: "running" }))
        .mockResolvedValueOnce(Response.json({ status: "cancelled" }))
        .mockRejectedValueOnce(new Error("offline"));
    const created = await chatRoutes.POST(
        request(
            "POST",
            { ...origin, "Content-Type": "application/json; charset=utf-8" },
            "{}"
        ),
        ctx()
    );
    expect(created.headers.get("Location")).toBe("/api/chats/" + chat);
    expect(
        (await chatRoutes.GET(request("GET"), ctx(chat, "messages"))).status
    ).toBe(200);
    expect(
        (await chatRoutes.GET(request("GET"), ctx(chat, "runs", run))).status
    ).toBe(200);
    expect(
        (
            await chatRoutes.PUT(
                request("PUT", origin),
                ctx(chat, "runs", run, "cancellation")
            )
        ).status
    ).toBe(200);
    expect(
        (await chatRoutes.DELETE(request("DELETE", origin), ctx(chat))).status
    ).toBe(502);
    expect(
        (await chatRoutes.POST(request("POST", origin, "{}"), ctx())).status
    ).toBe(415);
    expect(
        (await chatRoutes.GET(request("GET"), ctx(chat, "runs", "invalid")))
            .status
    ).toBe(404);
    expect(
        (
            await chatRoutes.GET(
                request("GET"),
                ctx(chat, "runs", run, "unrelated")
            )
        ).status
    ).toBe(404);
});

test("chat proxy limits request bytes before forwarding and rejects unreadable bodies", async () => {
    const options = {
        method: "POST",
        headers: {
            Origin: "http://localhost:3000",
            "Content-Type": "Application/JSON",
        },
    };
    const context = { params: Promise.resolve({}) };
    const url = "http://localhost:3000/api/chats";
    const large = await chatRoutes.POST(
        new Request(url, { ...options, body: "💬".repeat(33_000) }),
        context
    );
    expect(large.status).toBe(413);
    expect(large.headers.get("content-type")).toBe("application/problem+json");
    expect((await large.json()).code).toBe("chat_body_too_large");
    const advertised = await chatRoutes.POST(
        new Request(url, {
            ...options,
            headers: { ...options.headers, "Content-Length": "200000" },
            body: "{}",
        }),
        context
    );
    expect(advertised.status).toBe(413);
    const invalid = await chatRoutes.POST(
        new Request(url, { ...options, body: Uint8Array.of(0xff) }),
        context
    );
    expect(invalid.status).toBe(400);
    expect(chatRequest).not.toHaveBeenCalled();
});

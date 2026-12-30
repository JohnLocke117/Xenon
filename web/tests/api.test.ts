import { beforeEach, expect, test, vi } from "vitest";
import * as chatRoutes from "@/app/api/chats/[[...segments]]/route";
import * as projectRoutes from "@/app/api/projects/[[...segments]]/route";
import * as llmRoutes from "@/app/api/llm/[[...segments]]/route";
import * as session from "@/app/api/session/route";
import * as pats from "@/app/api/pats/route";
import { DELETE } from "@/app/api/pats/[token_id]/route";
import { chatRequest, llmRequest, patRequest, sessionId } from "@/lib/backend";
import { resolveSession } from "@/lib/store";

vi.mock("@/lib/backend", () => ({
    sessionId: vi.fn(),
    patRequest: vi.fn(),
    chatRequest: vi.fn(),
    llmRequest: vi.fn(),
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

const configurationId = "llmc_01988150ab0070008000000000000001";
const settingsOrigin = "http://localhost:3000";
const settingsJsonHeaders = {
    Origin: settingsOrigin,
    "Content-Type": "Application/JSON; charset=utf-8",
};

test.each([
    ["GET", "providers"],
    ["GET", "active"],
    ["PUT", "active", '{"configuration_id":null}'],
    ["GET", "instructions"],
    ["PUT", "instructions", '{"instructions":"Use short examples."}'],
    ["GET", "configurations"],
    [
        "POST",
        "configurations",
        '{"name":"Work","provider":"openrouter","model":"openrouter/free","api_key":"fixture"}',
    ],
    ["GET", `configurations/${configurationId}`],
    ["PATCH", `configurations/${configurationId}`, '{"version":1}'],
    ["DELETE", `configurations/${configurationId}`],
    [
        "PUT",
        `configurations/${configurationId}/credential`,
        '{"api_key":"fixture"}',
    ],
    ["POST", "test-connection", '{"provider":"mock"}'],
    ["GET", "models/openrouter"],
    ["GET", "models/mock"],
    ["GET", "models/openrouter/detail?model_id=openrouter%2Ffree"],
] as const)(
    "LLM settings proxy forwards %s %s",
    async (method, path, body?: string) => {
        const request = new Request(`${settingsOrigin}/api/llm/${path}`, {
            method,
            headers: settingsJsonHeaders,
            body,
        });
        const segments = path.split("?")[0].split("/");
        const successStatus =
            method === "POST" && path === "configurations" ? 201 : 200;
        vi.mocked(llmRequest).mockResolvedValue(
            method === "DELETE"
                ? new Response(null, { status: 204 })
                : Response.json({ ok: true }, { status: successStatus })
        );

        const response = await llmRoutes[method](request, {
            params: Promise.resolve({ segments }),
        });

        expect(llmRequest).toHaveBeenCalledExactlyOnceWith(
            path,
            method,
            body,
            request.signal
        );
        expect(response.headers.get("cache-control")).toBe("no-store");
        if (method === "DELETE") {
            expect(response.status).toBe(204);
            expect(response.body).toBeNull();
            expect(response.headers.has("content-type")).toBe(false);
        } else {
            expect(response.status).toBe(successStatus);
            expect(response.headers.get("content-type")).toBe(
                "application/json"
            );
            expect(await response.json()).toEqual({ ok: true });
        }
    }
);

test.each([
    { segments: undefined },
    { segments: ["models", "unknown"] },
    { segments: ["models", "openrouter", "unknown"] },
    { segments: ["configurations", "invalid-id"] },
    { segments: ["configurations", configurationId, "unknown"] },
])(
    "LLM settings proxy rejects unsupported path $segments",
    async ({ segments }) => {
        const response = await llmRoutes.GET(new Request(settingsOrigin), {
            params: Promise.resolve({ segments }),
        });
        expect(response.status).toBe(404);
        expect(llmRequest).not.toHaveBeenCalled();
    }
);

test("LLM settings proxy rejects unsupported methods before forwarding", async () => {
    const response = await llmRoutes.PUT(
        new Request(settingsOrigin, { method: "PUT" }),
        { params: Promise.resolve({ segments: ["providers"] }) }
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(llmRequest).not.toHaveBeenCalled();
});

test.each<{
    description: string;
    headers: HeadersInit;
    body: BodyInit;
    status: number;
}>([
    {
        description: "missing origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        status: 403,
    },
    {
        description: "missing content type",
        headers: { Origin: settingsOrigin },
        body: "{}",
        status: 415,
    },
    {
        description: "oversized body",
        headers: settingsJsonHeaders,
        body: "x".repeat(16 * 1024 + 1),
        status: 413,
    },
    {
        description: "unreadable body",
        headers: settingsJsonHeaders,
        body: Uint8Array.of(0xff),
        status: 400,
    },
])(
    "LLM settings proxy rejects a request with $description",
    async ({ headers, body, status }) => {
        const response = await llmRoutes.POST(
            new Request(settingsOrigin, { method: "POST", headers, body }),
            { params: Promise.resolve({ segments: ["configurations"] }) }
        );
        expect(response.status).toBe(status);
        expect(response.headers.get("content-type")).toBe(
            "application/problem+json"
        );
        expect(llmRequest).not.toHaveBeenCalled();
    }
);

test("LLM settings proxy returns a safe error when the backend is unavailable", async () => {
    vi.mocked(llmRequest).mockRejectedValue(
        new Error("Internal provider detail")
    );
    const response = await llmRoutes.GET(new Request(settingsOrigin), {
        params: Promise.resolve({ segments: ["active"] }),
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
        status: 502,
        detail: "LLM settings are temporarily unavailable.",
    });
});

const project = "proj_01988150ab0070008000000000000001";

test.each([
    ["GET", "", "", 200],
    ["GET", project, "", 200],
    ["POST", "", '{"name":"Research"}', 201],
    ["PATCH", project, '{"instructions":null}', 200],
    ["DELETE", project, "", 204],
] as const)(
    "project proxy forwards %s %s in the signed-in session",
    async (method, id, body, status) => {
        const query = method === "GET" && !id ? "?limit=10" : "";
        const request = new Request(
            `${settingsOrigin}/api/projects${id ? "/" + id : ""}${query}`,
            {
                method,
                headers: settingsJsonHeaders,
                body: body || undefined,
            }
        );
        vi.mocked(chatRequest).mockResolvedValueOnce(
            status === 204
                ? new Response(null, { status })
                : Response.json(
                      { id: project },
                      {
                          status,
                          headers:
                              status === 201
                                  ? { Location: "/api/v1/projects/" + project }
                                  : {},
                      }
                  )
        );
        const response = await projectRoutes[method](request, {
            params: Promise.resolve({ segments: id ? [id] : [] }),
        });
        expect(response.status).toBe(status);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(chatRequest).toHaveBeenCalledExactlyOnceWith(
            {
                method,
                path: (id ? "/" + id : "") + query,
                body: body || undefined,
                headers: {},
                signal: request.signal,
                stream: false,
            },
            "projects"
        );
        if (status === 201)
            expect(response.headers.get("Location")).toBe(
                "/api/projects/" + project
            );
    }
);

test("project proxy rejects invalid paths, cross-origin edits and oversized payloads", async () => {
    const base = { params: Promise.resolve({ segments: [] }) };
    const item = { params: Promise.resolve({ segments: [project] }) };
    const request = (
        method: string,
        headers = settingsJsonHeaders,
        body?: string
    ) => new Request(settingsOrigin, { method, headers, body });

    for (const segments of [[project, "other"], ["bad-id"]]) {
        expect(
            (
                await projectRoutes.GET(request("GET"), {
                    params: Promise.resolve({ segments }),
                })
            ).status
        ).toBe(404);
    }
    expect((await projectRoutes.POST(request("POST"), item)).status).toBe(405);
    expect(
        (
            await projectRoutes.POST(
                request("POST", {
                    ...settingsJsonHeaders,
                    Origin: "https://elsewhere.invalid",
                }),
                base
            )
        ).status
    ).toBe(403);
    expect(
        (
            await projectRoutes.PATCH(
                request(
                    "PATCH",
                    {
                        ...settingsJsonHeaders,
                        "Content-Type": "text/plain",
                    },
                    "{}"
                ),
                item
            )
        ).status
    ).toBe(415);
    expect(
        (
            await projectRoutes.POST(
                request("POST", settingsJsonHeaders, "X".repeat(32769)),
                base
            )
        ).status
    ).toBe(413);
    expect(chatRequest).not.toHaveBeenCalled();
    vi.mocked(chatRequest).mockRejectedValueOnce(new Error("offline"));
    expect((await projectRoutes.GET(request("GET"), base)).status).toBe(502);
});

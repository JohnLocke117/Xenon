import { beforeEach, expect, test, vi } from "vitest";
import { getToken } from "next-auth/jwt";
import {
    chatRequest,
    profile,
    provisionUser,
    patRequest,
    loadPATPage,
    llmRequest,
} from "@/lib/backend";
import { resolveSession, revoke } from "@/lib/store";

vi.mock("server-only", () => ({}));
vi.mock("next-auth/jwt", () => ({ getToken: vi.fn() }));
vi.mock("next/headers", () => ({ headers: () => new Headers() }));
vi.mock("next/navigation", () => ({
    redirect: (path: string) => {
        throw new Error(path);
    },
}));
vi.mock("@/lib/store", () => ({ resolveSession: vi.fn(), revoke: vi.fn() }));
vi.mock("@/lib/config", () => ({
    config: () => ({
        web: {
            url: "https://web.invalid",
            backend_url: "https://api.invalid",
            timeout_seconds: 2,
        },
    }),
    secret: (key: string) => key,
}));

const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", fetcher);
    vi.mocked(getToken).mockResolvedValue({ sessionId: "session" } as never);
    vi.mocked(resolveSession).mockResolvedValue({
        access: "access",
        deadline: 123,
    });
});

test("profile sends the user's auth and update without the internal service token", async () => {
    fetcher.mockResolvedValue(Response.json({ name: "Alice" }));
    expect((await profile("PATCH", "Alice")).deadline).toBe(123);
    expect(fetcher).toHaveBeenCalledWith(
        "https://api.invalid/api/v1/users/me",
        expect.objectContaining({
            method: "PATCH",
            body: '{"name":"Alice"}',
            headers: {
                Authorization: "Bearer access",
                "Content-Type": "application/json",
            },
            redirect: "error",
        })
    );
    expect(getToken).toHaveBeenCalledWith(
        expect.objectContaining({ secureCookie: true })
    );
});

test("missing and rejected profiles redirect, with revocation for rejected credentials", async () => {
    vi.mocked(resolveSession).mockResolvedValueOnce(null);
    await expect(profile("GET")).rejects.toThrow("/login?expired=1");
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(profile("GET")).rejects.toThrow("/login?expired=1");
    expect(revoke).toHaveBeenCalledWith("session");
    fetcher.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    await expect(profile("GET")).rejects.toThrow("Profile request failed 503");
});

test("internal calls use BFF credentials and validate PAT identifiers", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ name: "Alice" }));
    await expect(provisionUser("keycloak")).resolves.toEqual({ name: "Alice" });
    expect(fetcher).toHaveBeenCalledWith(
        "https://api.invalid/auth/provision",
        expect.objectContaining({
            headers: expect.objectContaining({
                "X-BFF-Service-Token": "BFF_SERVICE_TOKEN",
            }),
        })
    );
    fetcher.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await expect(provisionUser("keycloak")).rejects.toThrow(
        "Provisioning failed 409"
    );
    fetcher.mockClear();
    expect(
        (await patRequest({ method: "DELETE", tokenId: "invalid" })).response
            .status
    ).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await patRequest({ method: "DELETE", tokenId: "pat_" + "a".repeat(32) });
    expect(revoke).toHaveBeenCalledWith("session");
    fetcher.mockResolvedValueOnce(Response.json([]));
    expect((await loadPATPage()).now).toBeGreaterThan(0);
    vi.mocked(getToken).mockResolvedValueOnce(null);
    expect((await patRequest({ method: "GET" })).response.status).toBe(401);
});

test("chat proxy uses caller credentials and preserves abort and concurrency controls", async () => {
    const controller = new AbortController();
    const operation = {
        path: "/chat_1/runs",
        method: "POST",
        headers: { "Idempotency-Key": "stable" },
        body: "{}",
        signal: controller.signal,
        stream: true,
    };
    fetcher.mockResolvedValueOnce(Response.json({ status: "pending" }));
    expect((await chatRequest(operation)).status).toBe(200);
    expect(fetcher).toHaveBeenLastCalledWith(
        "https://api.invalid/api/v1/chats/chat_1/runs",
        expect.objectContaining({
            signal: controller.signal,
            headers: {
                Authorization: "Bearer access",
                "Content-Type": "application/json",
                "Idempotency-Key": "stable",
            },
        })
    );
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await chatRequest({ ...operation, method: "GET", stream: false });
    expect(revoke).toHaveBeenCalledWith("session");
    vi.mocked(resolveSession).mockResolvedValueOnce(null);
    expect((await chatRequest(operation)).status).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(2);
});

test("LLM settings use the current session for both dashboard reads and mutations", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ instructions: null }));
    const read = await llmRequest("instructions", "GET");
    expect(await read.json()).toEqual({ instructions: null });
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.invalid/api/v1/llm/instructions");
    expect(options).toMatchObject({
        method: "GET",
        cache: "no-store",
        headers: { Authorization: "Bearer access" },
        signal: expect.any(AbortSignal),
    });

    const abort = new AbortController();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const saved = await llmRequest(
        "instructions",
        "PUT",
        '{"instructions":null}',
        abort.signal
    );
    expect(saved.status).toBe(401);
    const [, mutation] = fetcher.mock.calls[1];
    expect(mutation).toMatchObject({
        method: "PUT",
        body: '{"instructions":null}',
    });
    abort.abort();
    expect(mutation?.signal?.aborted).toBe(true);
    expect(revoke).toHaveBeenCalledWith("session");

    vi.mocked(resolveSession).mockResolvedValueOnce(null);
    expect((await llmRequest("instructions", "GET")).status).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(2);
});

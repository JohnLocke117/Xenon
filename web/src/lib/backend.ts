import "server-only";
import { getToken } from "next-auth/jwt";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { config, secret } from "./config";
import { revoke, resolveSession } from "./store";
import type { XenonUser } from "@/types/xenon";

export async function sessionId() {
    const token = await getToken({
        req: { headers: new Headers(await headers()) },
        secret: secret("AUTH_SECRET"),
        secureCookie: config().web.url.startsWith("https:"),
    });
    return token?.sessionId;
}

async function request(
    access: string,
    path: string,
    method: string,
    body?: string,
    signal?: AbortSignal,
    forwardedHeaders?: Record<string, string>
) {
    const web = config().web;
    return fetch(web.backend_url + path, {
        method,
        headers: {
            Authorization: "Bearer " + access,
            "Content-Type": "application/json",
            ...forwardedHeaders,
            ...(path.startsWith("/auth/")
                ? { "X-BFF-Service-Token": secret("BFF_SERVICE_TOKEN") }
                : {}),
        },
        body,
        cache: "no-store",
        redirect: "error",
        signal: signal ?? AbortSignal.timeout(web.timeout_seconds * 1000),
    });
}
export async function provisionUser(access: string): Promise<XenonUser> {
    const response = await request(access, "/auth/provision", "POST");
    if (!response.ok) throw Error("Provisioning failed " + response.status);
    return response.json();
}
export async function profile(
    method: "GET" | "PATCH" | "DELETE",
    name?: string
) {
    const id = await sessionId();
    const session = id && (await resolveSession(id, "access"));
    if (!session) redirect("/login?expired=1");
    const response = await request(
        session.access,
        "/api/v1/users/me",
        method,
        name === undefined ? undefined : JSON.stringify({ name })
    );
    if (response.status === 401 || response.status === 403) {
        await revoke(id);
        redirect("/login?expired=1");
    }
    if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw Error(
            "Profile request failed " + (problem?.status ?? response.status)
        );
    }
    return { response, deadline: session.deadline };
}

type PATRequest =
    | { method: "GET" }
    | { method: "POST"; body: string }
    | { method: "DELETE"; tokenId: string };

export async function patRequest(operation: PATRequest) {
    const id = await sessionId();
    const session = id && (await resolveSession(id, "access"));
    if (!session)
        return { response: new Response(null, { status: 401 }), deadline: 0 };
    let path = "/auth/pats";
    if (operation.method === "DELETE") {
        if (!/^pat_[0-9a-f]{32}$/.test(operation.tokenId))
            return {
                response: new Response(null, { status: 404 }),
                deadline: session.deadline,
            };
        path += "/" + operation.tokenId;
    }
    const response = await request(
        session.access,
        path,
        operation.method,
        operation.method === "POST" ? operation.body : undefined
    );
    if (response.status === 401) await revoke(id);
    return { response, deadline: session.deadline };
}

export async function loadPATPage() {
    const result = await patRequest({ method: "GET" });
    return { ...result, now: Date.now() };
}

type ChatOperation = {
    path: string;
    method: string;
    body?: string;
    headers: Record<string, string>;
    signal: AbortSignal;
    stream: boolean;
};

export async function chatRequest(
    operation: ChatOperation,
    resource: "chats" | "projects" = "chats"
) {
    const id = await sessionId();
    const session = id && (await resolveSession(id, "access"));
    if (!session) return new Response(null, { status: 401 });
    const signal = operation.stream
        ? operation.signal
        : AbortSignal.any([
              operation.signal,
              AbortSignal.timeout(config().web.timeout_seconds * 1000),
          ]);
    const response = await request(
        session.access,
        `/api/v1/${resource}` + operation.path,
        operation.method,
        operation.body,
        signal,
        operation.headers
    );
    if (response.status === 401) await revoke(id);
    return response;
}

export async function llmRequest(
    path: string,
    method: string,
    body?: string,
    signal?: AbortSignal
) {
    const id = await sessionId();
    const session = id && (await resolveSession(id, "access"));
    if (!session) return new Response(null, { status: 401 });
    const response = await request(
        session.access,
        "/api/v1/llm/" + path,
        method,
        body,
        signal
            ? AbortSignal.any([
                  signal,
                  AbortSignal.timeout(config().web.timeout_seconds * 1000),
              ])
            : undefined
    );
    if (response.status === 401) await revoke(id);
    return response;
}

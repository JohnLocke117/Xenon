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

async function request(access: string, method: string, name?: string) {
    const provision = method === "POST";
    const web = config().web;
    return fetch(
        web.backend_url + (provision ? "/auth/provision" : "/api/v1/users/me"),
        {
            method,
            headers: {
                Authorization: "Bearer " + access,
                "Content-Type": "application/json",
                ...(provision
                    ? { "X-BFF-Service-Token": secret("BFF_SERVICE_TOKEN") }
                    : {}),
            },
            body: name === undefined ? undefined : JSON.stringify({ name }),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(web.timeout_seconds * 1000),
        }
    );
}
export async function provisionUser(access: string): Promise<XenonUser> {
    const response = await request(access, "POST");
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
    const response = await request(session.access, method, name);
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

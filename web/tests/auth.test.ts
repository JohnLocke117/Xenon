import type { NextAuthConfig } from "next-auth";
import { beforeEach, expect, test, vi } from "vitest";
import { logout } from "@/app/actions/logout";
import { provisionUser, sessionId } from "@/lib/backend";
import { createSession, resolveSession, revoke } from "@/lib/store";
import { signOut } from "@/auth";

const auth = vi.hoisted(() => ({
    build: undefined as undefined | (() => NextAuthConfig),
}));
vi.mock("next-auth", () => ({
    customFetch: Symbol.for("test.fetch"),
    default: (build: () => NextAuthConfig) => {
        auth.build = build;
        return { signOut: vi.fn(), handlers: { GET: vi.fn(), POST: vi.fn() } };
    },
}));
vi.mock("next-auth/providers/keycloak", () => ({
    default: (value: unknown) => value,
}));
vi.mock("next/navigation", () => ({
    redirect: (url: string) => {
        throw new Error(url);
    },
}));
vi.mock("@/lib/backend", () => ({
    provisionUser: vi.fn(),
    sessionId: vi.fn(),
}));
vi.mock("@/lib/store", () => ({
    createSession: vi.fn(),
    resolveSession: vi.fn(),
    revoke: vi.fn(),
}));
vi.mock("@/lib/config", () => ({
    config: () => ({
        web: { url: "https://web.invalid" },
        auth: {
            issuer: "https://id.invalid/realms/xenon",
            internal_url: "https://proxy.invalid",
            web_client: "web",
            absolute_seconds: 3600,
            timeout_seconds: 2,
        },
    }),
    secret: (key: string) => key,
}));

beforeEach(() => vi.resetAllMocks());

test("OIDC callbacks keep raw credentials in the session store", async () => {
    const options = auth.build!();
    const jwt = options.callbacks!.jwt!;
    const account = {
        type: "oidc" as const,
        provider: "keycloak",
        providerAccountId: "subject",
        access_token: "access",
        refresh_token: "refresh",
        id_token: "identity",
        expires_at: 100,
    };
    await expect(
        jwt({ user: {}, token: {}, account, profile: {} })
    ).rejects.toThrow("Incomplete Keycloak response");
    const user = {
        user_id: "user",
        name: "Alice",
        email: "alice@example.invalid",
        role: "basic" as const,
    };
    vi.mocked(provisionUser).mockResolvedValue(user);
    vi.mocked(createSession).mockResolvedValue("session");
    const claims = await jwt({
        user: {},
        token: {},
        account,
        profile: { sub: "subject" },
    });
    expect(claims).toEqual({ sessionId: "session", xenonUser: user });
    expect(createSession).toHaveBeenCalledWith(
        "subject",
        { access: "access", refresh: "refresh", id: "identity" },
        100
    );
    expect(await jwt({ user: {}, token: {} })).toBeNull();
    expect(await jwt({ user: {}, token: { sessionId: "session" } })).toBeNull();
    vi.mocked(resolveSession).mockResolvedValue({
        access: "access",
        deadline: 100,
    });
    expect(await jwt({ user: {}, token: { sessionId: "session" } })).toEqual({
        sessionId: "session",
    });
    await options.events!.signOut!({ token: { sessionId: "session" } });
    expect(revoke).toHaveBeenCalledWith("session");
});

test("OIDC transport pins the public origin and uses the private issuer route", async () => {
    const provider = auth.build!().providers[0] as unknown as Record<
        symbol,
        typeof fetch
    >;
    const request = provider[Symbol.for("test.fetch")];
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", send);
    await expect(request("https://other.invalid/token")).rejects.toThrow(
        "Unexpected identity endpoint"
    );
    await request("https://id.invalid/realms/xenon/token?test=1");
    expect(send).toHaveBeenCalledWith(
        new URL("https://proxy.invalid/realms/xenon/token?test=1"),
        expect.objectContaining({ redirect: "error" })
    );
});

test("logout clears the local session and sends an ID token hint only when available", async () => {
    await expect(logout(true)).rejects.toThrow("/login?expired=1");
    expect(signOut).toHaveBeenCalledWith({ redirect: false, redirectTo: "/" });
    await expect(logout()).rejects.toThrow("/?reauth=1");
    vi.mocked(sessionId).mockResolvedValue("session");
    vi.mocked(revoke).mockResolvedValue("hint");
    await expect(logout()).rejects.toThrow(
        /https:\/\/id.invalid.*id_token_hint=hint/
    );
});

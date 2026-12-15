import NextAuth, { customFetch } from "next-auth";
import Keycloak from "next-auth/providers/keycloak";
import { config, secret } from "./lib/config";
import { createSession, resolveSession, revoke } from "./lib/store";
import { provisionUser } from "./lib/backend";

export const { handlers, auth, signIn, signOut } = NextAuth(() => {
    const a = config().auth;
    const provider = {
        clientId: a.web_client,
        clientSecret: secret("AUTH_KEYCLOAK_SECRET"),
        issuer: a.issuer,
        [customFetch]: async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(input instanceof Request ? input.url : input);
            if (url.origin !== new URL(a.issuer).origin)
                throw Error("Unexpected identity endpoint");
            return fetch(new URL(url.pathname + url.search, a.internal_url), {
                ...init,
                redirect: "error",
                signal: AbortSignal.timeout(a.timeout_seconds * 1000),
            });
        },
    };
    return {
        secret: secret("AUTH_SECRET"),
        trustHost: true,
        useSecureCookies: config().web.url.startsWith("https:"),
        providers: [
            Keycloak(provider),
            Keycloak({
                ...provider,
                id: "keycloak-registration",
                authorization: { params: { prompt: "create" } },
            }),
        ],
        session: { strategy: "jwt", maxAge: a.absolute_seconds },
        events: {
            async signOut(event) {
                if ("token" in event && event.token?.sessionId)
                    await revoke(event.token.sessionId);
            },
        },
        callbacks: {
            async jwt({ token, account, profile }) {
                if (account) {
                    if (
                        !profile?.sub ||
                        !account.access_token ||
                        !account.refresh_token ||
                        !account.id_token ||
                        !account.expires_at
                    )
                        throw Error("Incomplete Keycloak response");
                    const user = await provisionUser(account.access_token);
                    const sessionId = await createSession(
                        profile.sub,
                        {
                            access: account.access_token,
                            refresh: account.refresh_token,
                            id: account.id_token,
                        },
                        account.expires_at
                    );
                    return { sessionId, xenonUser: user };
                }
                if (
                    !token.sessionId ||
                    !(await resolveSession(token.sessionId))
                )
                    return null;
                return token;
            },
            async session({ session, token }) {
                session.user.xenon = token.xenonUser;
                return session;
            },
        },
    };
});

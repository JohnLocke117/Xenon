export type AuthIntent = "login" | "signup" | "expired" | "reauth";

export type AuthQuery = {
    mode?: string | string[];
    expired?: string | string[];
    reauth?: string | string[];
};

export function authIntent(query: AuthQuery): AuthIntent {
    if (query.mode === "signup") return "signup";
    if (query.expired !== undefined) return "expired";
    if (query.reauth !== undefined) return "reauth";
    return "login";
}

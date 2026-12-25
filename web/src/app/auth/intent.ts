export type AuthIntent = "login" | "expired" | "reauth";

export type AuthQuery = {
    expired?: string | string[];
    reauth?: string | string[];
};

export function authIntent(query: AuthQuery): AuthIntent {
    if (query.expired !== undefined) return "expired";
    if (query.reauth !== undefined) return "reauth";
    return "login";
}

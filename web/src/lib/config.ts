import "server-only";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { parse } from "yaml";

type Settings = {
    production: boolean;
    docker: {
        database: { host: string };
        auth: { internal_url: string };
        web: { backend_url: string };
    };
    database: { host: string; port: number; name: string; web_user: string };
    web: { url: string; backend_url: string; timeout_seconds: number };
    auth: {
        issuer: string;
        internal_url: string;
        realm: string;
        web_client: string;
        idle_seconds: number;
        absolute_seconds: number;
        activity_seconds: number;
        refresh_seconds: number;
        access_seconds: number;
        sweep_seconds: number;
        retry_limit: number;
        timeout_seconds: number;
    };
};

let cached: Settings | undefined;
export function config(): Settings {
    if (cached) return cached;
    const value: Settings = parse(readFileSync("../config.yaml", "utf8"));
    if (process.env.XENON_CONTAINER === "1") {
        value.database.host = value.docker.database.host;
        value.auth.internal_url = value.docker.auth.internal_url;
        value.web.backend_url = value.docker.web.backend_url;
    }
    const a = value.auth;
    for (const seconds of [
        a.idle_seconds,
        a.absolute_seconds,
        a.activity_seconds,
        a.refresh_seconds,
        a.access_seconds,
        a.sweep_seconds,
        a.retry_limit,
        a.timeout_seconds,
        value.web.timeout_seconds,
    ]) {
        if (!Number.isSafeInteger(seconds) || seconds <= 0)
            throw Error("Invalid time or retry limit");
    }
    if (
        a.idle_seconds > a.absolute_seconds ||
        a.activity_seconds >= a.idle_seconds ||
        a.refresh_seconds >= a.access_seconds
    )
        throw Error("Invalid session deadlines");
    for (const url of [
        a.issuer,
        value.web.url,
        a.internal_url,
        value.web.backend_url,
    ]) {
        if (value.production && new URL(url).protocol !== "https:")
            throw Error("HTTPS required");
    }
    cached = value;
    return value;
}

const webSecrets = [
    "AUTH_SECRET",
    "AUTH_KEYCLOAK_SECRET",
    "BFF_SERVICE_TOKEN",
    "SESSION_ENCRYPTION_KEY",
    "WEB_DB_PASSWORD",
] as const;
type WebSecret = (typeof webSecrets)[number];

let credentials: Partial<Record<WebSecret, string>> | undefined;

export function secret(name: WebSecret): string {
    if (!credentials) {
        const infra: NodeJS.Dict<string> = existsSync("../infra/.env")
            ? parseEnv(readFileSync("../infra/.env", "utf8"))
            : {};
        credentials = {};
        for (const key of webSecrets) {
            const shared =
                key === "WEB_DB_PASSWORD" || key === "AUTH_KEYCLOAK_SECRET";
            credentials[key] =
                process.env[key] ?? (shared ? infra[key] : undefined);
        }
    }
    const value = credentials[name];
    if (!value || value.length < 32)
        throw Error("Missing or short secret " + name);
    return value;
}

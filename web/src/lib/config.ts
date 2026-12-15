import { readFileSync } from "node:fs";
import { parse } from "yaml";

type Settings = {
    production: boolean;
    database: { host: string; port: number; name: string };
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
    const value: Settings = parse(
        readFileSync(process.env.XENON_CONFIG ?? "../config.yaml", "utf8")
    );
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
export function secret(name: string) {
    const value = process.env[name];
    if (!value || value.length < 32)
        throw Error("Missing or short secret " + name);
    return value;
}

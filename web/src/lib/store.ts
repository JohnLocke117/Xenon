import { Pool } from "pg";
import {
    createHash,
    randomBytes,
    createCipheriv,
    createDecipheriv,
} from "node:crypto";
import { config, secret } from "./config.ts";

type Credentials = { access: string; refresh: string; id: string };
type Row = {
    credentials: string;
    keycloak_subject: string;
    access_expires_at: Date;
    deadline: Date;
    revoked_at: Date | null;
    expired: boolean;
};
let pool: Pool | undefined;
function db() {
    const { host, port, name } = config().database;
    pool ??= new Pool({
        host,
        port,
        database: name,
        user: "xenon_web",
        password: secret("WEB_DB_PASSWORD"),
        connectionTimeoutMillis: config().web.timeout_seconds * 1000,
    });
    return pool;
}
function hash(id: string) {
    return createHash("sha256").update(id).digest("hex");
}
function key() {
    return createHash("sha256")
        .update(secret("SESSION_ENCRYPTION_KEY"))
        .digest();
}
function seal(tokens: Credentials, id: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key(), iv);
    cipher.setAAD(Buffer.from(id));
    const encrypted = Buffer.concat([
        cipher.update(JSON.stringify(tokens)),
        cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString(
        "base64"
    );
}
function open(data: string, id: string): Credentials {
    const raw = Buffer.from(data, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    cipher.setAAD(Buffer.from(id));
    cipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(
        Buffer.concat([
            cipher.update(raw.subarray(28)),
            cipher.final(),
        ]).toString()
    );
}
export async function createSession(
    sub: string,
    tokens: Credentials,
    expires: number
) {
    const id = randomBytes(32).toString("hex");
    const digest = hash(id);
    await db().query(
        `INSERT INTO bff.web_session(session_id_hash,keycloak_subject,credentials,access_expires_at,absolute_expires_at)
 VALUES ($1,$2,$3,to_timestamp($4),now()+$5*interval '1 second')`,
        [
            digest,
            sub,
            seal(tokens, digest),
            expires,
            config().auth.absolute_seconds,
        ]
    );
    return id;
}
async function oidc(endpoint: "token" | "logout", refresh: string) {
    const a = config().auth;
    return fetch(
        a.internal_url +
            "/realms/" +
            a.realm +
            "/protocol/openid-connect/" +
            endpoint,
        {
            method: "POST",
            body: new URLSearchParams({
                client_id: a.web_client,
                client_secret: secret("AUTH_KEYCLOAK_SECRET"),
                refresh_token: refresh,
                ...(endpoint === "token"
                    ? { grant_type: "refresh_token" }
                    : {}),
            }),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(a.timeout_seconds * 1000),
        }
    );
}
const deadline =
    "LEAST(absolute_expires_at,last_activity_at+$2*interval '1 second')";
const revokeSql =
    "UPDATE bff.web_session SET revoked_at=COALESCE(revoked_at,now()) WHERE session_id_hash=$1";

/** Hold one row lock while rotating credentials. Polls never extend the idle deadline. */
export async function resolveSession(
    id: string,
    mode: "read" | "activity" | "access" = "read"
) {
    const digest = hash(id);
    const a = config().auth;
    const client = await db().connect();
    try {
        await client.query("BEGIN");
        const row = (
            await client.query<Row>(
                `SELECT *, ${deadline} AS deadline, ${deadline}<=clock_timestamp() AS expired FROM bff.web_session WHERE session_id_hash=$1 FOR UPDATE`,
                [digest, a.idle_seconds]
            )
        ).rows[0];
        if (!row || row.revoked_at || row.expired) {
            if (row?.expired) await client.query(revokeSql, [digest]);
            await client.query("COMMIT");
            return null;
        }
        let until = row.deadline;
        if (mode === "activity") {
            until = (
                await client.query<{ deadline: Date }>(
                    `UPDATE bff.web_session SET last_activity_at=clock_timestamp(),updated_at=now() WHERE session_id_hash=$1 RETURNING ${deadline} AS deadline`,
                    [digest, a.idle_seconds]
                )
            ).rows[0].deadline;
        }
        let tokens = open(row.credentials, digest);
        if (
            mode !== "read" &&
            row.access_expires_at.getTime() <=
                Date.now() + a.refresh_seconds * 1000
        ) {
            const res = await oidc("token", tokens.refresh);
            const data = await res.json();
            if (res.status === 400 && data.error === "invalid_grant") {
                await client.query(revokeSql, [digest]);
                await client.query("COMMIT");
                return null;
            }
            if (
                !res.ok ||
                typeof data.access_token !== "string" ||
                !Number.isFinite(data.expires_in)
            )
                throw Error("Identity service unavailable");
            tokens = {
                access: data.access_token,
                refresh: data.refresh_token ?? tokens.refresh,
                id: data.id_token ?? tokens.id,
            };
            await client.query(
                "UPDATE bff.web_session SET credentials=$2,access_expires_at=now()+$3*interval '1 second',updated_at=now() WHERE session_id_hash=$1",
                [digest, seal(tokens, digest), data.expires_in]
            );
        }
        await client.query("COMMIT");
        return until.getTime() > Date.now()
            ? { access: tokens.access, deadline: until.getTime() }
            : null;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}
export async function revoke(id: string) {
    const digest = hash(id);
    const row = (
        await db().query<{ credentials: string }>(
            revokeSql + " RETURNING credentials",
            [digest]
        )
    ).rows[0];
    return row ? open(row.credentials, digest).id : undefined;
}

/** Back-channel logout also covers suspended browsers. */
export async function sweep() {
    const a = config().auth;
    const rows = await db().query<{
        session_id_hash: string;
        credentials: string;
    }>(
        `UPDATE bff.web_session SET revoked_at=coalesce(revoked_at,now()),attempts=attempts+1,
 next_attempt_at=now()+($3*power(2,least(attempts,8)))*interval '1 second'
 WHERE id IN (SELECT id FROM bff.web_session WHERE (revoked_at IS NOT NULL OR last_activity_at+$1*interval '1 second'<=now() OR absolute_expires_at<=now())
 AND attempts<$2 AND next_attempt_at<=now() LIMIT 50 FOR UPDATE SKIP LOCKED)
 RETURNING session_id_hash,credentials`,
        [a.idle_seconds, a.retry_limit, a.sweep_seconds]
    );
    for (const row of rows.rows) {
        try {
            const res = await oidc(
                "logout",
                open(row.credentials, row.session_id_hash).refresh
            );
            if (res.ok)
                await db().query(
                    "DELETE FROM bff.web_session WHERE session_id_hash=$1",
                    [row.session_id_hash]
                );
            else
                process.stderr.write(
                    JSON.stringify({
                        event: "logout_retry",
                        status: res.status,
                    }) + "\n"
                );
        } catch {
            process.stderr.write('{"event":"logout_unavailable"}\n');
        }
    }
    await db().query(
        "DELETE FROM bff.web_session WHERE attempts >= $1 AND absolute_expires_at<now()",
        [a.retry_limit]
    );
}

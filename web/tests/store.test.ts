import { beforeEach, expect, test, vi } from "vitest";
import { createSession, resolveSession, revoke, sweep } from "@/lib/store";

const db = vi.hoisted(() => ({
    query: vi.fn(),
    transaction: vi.fn(),
    release: vi.fn(),
}));
vi.mock("pg", () => ({
    Pool: class {
        query = db.query;
        connect = async () => ({ query: db.transaction, release: db.release });
    },
}));
vi.mock("@/lib/config", () => ({
    config: () => ({
        database: { host: "db", port: 5432, name: "xenon", web_user: "web" },
        web: { timeout_seconds: 2 },
        auth: {
            absolute_seconds: 300,
            idle_seconds: 60,
            refresh_seconds: 10,
            timeout_seconds: 2,
            sweep_seconds: 5,
            retry_limit: 3,
            internal_url: "https://id.invalid",
            realm: "xenon",
            web_client: "web",
        },
    }),
    secret: () => "test secret",
}));

const tokens = { access: "access", refresh: "refresh", id: "identity" };
const remote = vi.fn<typeof fetch>();
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", remote);
});

async function fixture(nearExpiry = false) {
    const until = new Date(Date.now() + 60_000);
    const id = await createSession(
        "subject",
        tokens,
        Math.floor(Date.now() / 1000) + 300
    );
    const [, [digest, , credentials]] = db.query.mock.calls[0];
    const row = {
        deadline: until,
        access_expires_at: new Date(Date.now() + (nearExpiry ? 0 : 300_000)),
        credentials,
        revoked_at: null,
        expired: false,
    };
    return { id, digest, row, until };
}

test("session secrets are encrypted and a read neither refreshes nor extends the session", async () => {
    const { id, digest, row, until } = await fixture(true);
    expect(digest).not.toBe(id);
    expect(row.credentials).not.toContain(tokens.refresh);
    db.transaction
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows: [row] });
    await expect(resolveSession(id)).resolves.toEqual({
        access: "access",
        deadline: until.getTime(),
    });
    expect(remote).not.toHaveBeenCalled();
    expect(db.transaction.mock.calls.map(([sql]) => sql.split(" ")[0])).toEqual(
        ["BEGIN", "SELECT", "COMMIT"]
    );
    expect(db.release).toHaveBeenCalled();
    db.query.mockResolvedValueOnce({ rows: [row] });
    await expect(revoke(id)).resolves.toBe("identity");
});

test("activity extends the deadline and rotates expiring credentials", async () => {
    const { id, row, until } = await fixture(true);
    db.transaction
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows: [row] })
        .mockResolvedValueOnce({ rows: [{ deadline: until }] });
    remote.mockResolvedValueOnce(
        Response.json({ access_token: "rotated", expires_in: 60 })
    );
    expect(await resolveSession(id, "activity")).toEqual({
        access: "rotated",
        deadline: until.getTime(),
    });
    expect(remote).toHaveBeenCalledWith(
        expect.stringMatching(/\/token$/),
        expect.objectContaining({ method: "POST" })
    );
    expect(db.transaction).toHaveBeenLastCalledWith("COMMIT");
});

test("expired sessions and invalid refresh grants are revoked", async () => {
    const { id, row } = await fixture(true);
    db.transaction
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows: [{ ...row, expired: true }] });
    await expect(resolveSession(id, "access")).resolves.toBeNull();
    expect(remote).not.toHaveBeenCalled();
    db.transaction
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows: [row] });
    remote.mockResolvedValueOnce(
        Response.json({ error: "invalid_grant" }, { status: 400 })
    );
    await expect(resolveSession(id, "access")).resolves.toBeNull();
    expect(db.transaction).toHaveBeenLastCalledWith("COMMIT");
});

test("identity outages roll back without revoking the session", async () => {
    const { id, row } = await fixture(true);
    db.transaction
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows: [row] });
    remote.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(resolveSession(id, "access")).rejects.toThrow(
        "Identity service unavailable"
    );
    expect(db.transaction).toHaveBeenLastCalledWith("ROLLBACK");
    expect(db.release).toHaveBeenCalled();
});

test("expiry sweep clears sessions after successful back-channel logout", async () => {
    const { digest, row } = await fixture();
    db.query.mockResolvedValueOnce({
        rows: [{ session_id_hash: digest, credentials: row.credentials }],
    });
    remote.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await sweep();
    expect(remote).toHaveBeenCalledWith(
        expect.stringMatching(/\/logout$/),
        expect.objectContaining({ method: "POST" })
    );
    expect(
        db.query.mock.calls.some(
            ([sql, args]) => sql.includes("DELETE") && args[0] === digest
        )
    ).toBe(true);
});

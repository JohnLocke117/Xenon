import { beforeEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";

const files = vi.hoisted(() => ({ read: vi.fn(), exists: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("node:fs", async (original) => ({
    ...(await original<typeof import("node:fs")>()),
    readFileSync: files.read,
    existsSync: files.exists,
}));

const actual = await vi.importActual<{ readFileSync: typeof readFileSync }>(
    "node:fs"
);
const yaml = actual.readFileSync("../config.yaml", "utf8");

beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.stubEnv("XENON_CONTAINER", undefined);
    files.read.mockReturnValue(yaml);
});

test("uses private Compose hosts when running in a container and caches configuration", async () => {
    vi.stubEnv("XENON_CONTAINER", "1");
    const { config } = await import("@/lib/config");
    const settings = config();
    expect(settings.web.backend_url).toBe("http://api:8000");
    expect(settings.database.host).toBe("db");
    expect(config()).toBe(settings);
    expect(files.read).toHaveBeenCalledTimes(1);
});

test.each([
    ["idle_seconds: 1800", "idle_seconds: 0", "Invalid time"],
    [
        "refresh_seconds: 60",
        "refresh_seconds: 300",
        "Invalid session deadlines",
    ],
    ["production: false", "production: true", "HTTPS required"],
])("rejects invalid configuration %s", async (from, to, error) => {
    files.read.mockReturnValue(yaml.replace(from, to));
    const { config } = await import("@/lib/config");
    expect(config).toThrow(error);
});

test("only shared secrets can fall back to infra and process values take precedence", async () => {
    files.exists.mockReturnValue(true);
    files.read.mockReturnValue(
        "WEB_DB_PASSWORD=" + "d".repeat(40) + "\nAUTH_SECRET=" + "a".repeat(40)
    );
    vi.stubEnv("WEB_DB_PASSWORD", undefined);
    vi.stubEnv("AUTH_SECRET", undefined);
    vi.stubEnv("BFF_SERVICE_TOKEN", "b".repeat(40));
    const { secret } = await import("@/lib/config");
    expect(secret("WEB_DB_PASSWORD")).toBe("d".repeat(40));
    expect(secret("BFF_SERVICE_TOKEN")).toBe("b".repeat(40));
    expect(() => secret("AUTH_SECRET")).toThrow("Missing or short secret");
});

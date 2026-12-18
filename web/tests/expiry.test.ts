import { afterEach, expect, test, vi } from "vitest";
import { register } from "@/instrumentation";
import { sweep } from "@/lib/store";

vi.mock("@/lib/config", () => ({
    config: () => ({
        auth: { sweep_seconds: 1 },
        web: { url: "http://localhost:3000" },
    }),
}));
vi.mock("@/lib/store", () => ({ sweep: vi.fn() }));

afterEach(() => {
    const runtime = globalThis as typeof globalThis & {
        xenonExpiryTimer?: NodeJS.Timeout;
    };
    delete runtime.xenonExpiryTimer;
    vi.useRealTimers();
});

test("only runtime instrumentation starts one worker and failed sweeps retry", async () => {
    vi.useFakeTimers();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("AUTH_URL", undefined);
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    await register();
    expect(vi.getTimerCount()).toBe(0);
    vi.stubEnv("NEXT_PHASE", undefined);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.mocked(sweep)
        .mockResolvedValue(undefined)
        .mockRejectedValueOnce(new Error("offline"));
    await register();
    await register();
    expect(process.env.AUTH_URL).toBe("http://localhost:3000");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sweep).toHaveBeenCalledTimes(2);
    expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining("expiry_failed")
    );
});

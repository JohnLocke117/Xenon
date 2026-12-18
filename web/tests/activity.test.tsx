// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Activity } from "@/app/dashboard/activity";
import { logout } from "@/app/actions/logout";

vi.mock("@/app/actions/logout", () => ({ logout: vi.fn() }));
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

test("retries failed session polls and signs out when the session expires", async () => {
    vi.useFakeTimers();
    const channel = { postMessage: vi.fn(), close: vi.fn() };
    vi.stubGlobal(
        "BroadcastChannel",
        class {
            constructor() {
                return channel;
            }
        }
    );
    const send = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(Response.json({ deadline: Date.now() + 40 }))
        .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", send);
    const view = render(<Activity deadline={Date.now() + 10} interval={10} />);
    await vi.advanceTimersByTimeAsync(10);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20);
    expect(channel.postMessage).toHaveBeenCalledWith(0);
    expect(logout).toHaveBeenCalledWith(true);
    view.unmount();
    expect(channel.close).toHaveBeenCalled();
});

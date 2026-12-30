// @vitest-environment jsdom
import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PATManager } from "@/app/dashboard/pats/pat-manager";

const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", fetcher);
});
afterEach(cleanup);

function create() {
    fireEvent.change(screen.getByLabelText("Token name"), {
        target: { value: "Laptop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
}

test("shows a new token until the user dismisses it", async () => {
    fetcher.mockResolvedValueOnce(
        Response.json({ token: "secret" }, { status: 201 })
    );
    render(<PATManager tokens={[]} now={Date.now()} />);
    create();
    const field = await screen.findByLabelText<HTMLInputElement>(
        "New personal access token"
    );
    expect(field.value).toBe("secret");
    expect(
        screen.getByRole("dialog", { name: "Copy your token" })
    ).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("button", { name: "Create token" })).toBeNull();
    fireEvent.focus(field);
    fireEvent.click(screen.getByRole("button", { name: "Copy token" }));
    expect((await screen.findByRole("status")).textContent).toContain(
        "Select and copy"
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("New personal access token")).toBeNull();
    expect(router.refresh).toHaveBeenCalled();
});

test("revokes active tokens and shows expired and revoked states", async () => {
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const entry = {
        token_id: "first",
        name: "Laptop",
        created_at: "2026-01-01",
        expires_at: "2027-01-01",
        revoked_at: null,
    };
    render(
        <PATManager
            now={Date.parse("2026-12-01")}
            tokens={[
                entry,
                {
                    ...entry,
                    token_id: "second",
                    name: "Old",
                    expires_at: "2026-02-01",
                },
                {
                    ...entry,
                    token_id: "third",
                    name: "Revoked token",
                    revoked_at: "2026-02-01",
                },
            ]}
        />
    );
    for (const state of ["Active", "Expired", "Revoked"])
        expect(screen.getByText(state)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke Laptop" }));
    expect((await screen.findByRole("status")).textContent).toBe(
        "Token revoked."
    );
    expect(fetcher).toHaveBeenCalledWith(
        "/api/pats/first",
        expect.objectContaining({ method: "DELETE" })
    );
});

test("validation and expired sessions have different user outcomes", async () => {
    fetcher
        .mockResolvedValueOnce(new Response(null, { status: 422 }))
        .mockResolvedValueOnce(new Response(null, { status: 401 }));
    render(<PATManager tokens={[]} now={Date.now()} />);
    create();
    expect((await screen.findByRole("alert")).textContent).toContain(
        "valid expiration"
    );
    create();
    await waitFor(() =>
        expect(router.replace).toHaveBeenCalledWith("/login?expired=1")
    );
});

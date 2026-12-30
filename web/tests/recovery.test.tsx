// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ExpiredNotice } from "@/app/auth/expired-notice";
import TokenPageError from "@/app/dashboard/settings/pats/error";
afterEach(cleanup);

test("dismissing the expired session returns focus to sign in", () => {
    render(
        <>
            <ExpiredNotice />
            <form id="keycloak-entry">
                <button type="submit">Continue</button>
            </form>
        </>
    );
    fireEvent.click(
        screen.getByRole("button", { name: "Dismiss session notice" })
    );
    expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Continue" })
    );
});

test("the token page error lets users retry the failed load", () => {
    const retry = vi.fn();
    render(<TokenPageError retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
});

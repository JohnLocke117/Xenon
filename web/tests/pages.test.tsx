import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import Dashboard from "@/app/dashboard/page";
import PATPage from "@/app/dashboard/pats/page";
import Settings from "@/app/dashboard/settings/page";
import DashboardLayout from "@/app/dashboard/layout";
import Login from "@/app/login/page";
import Signup from "@/app/signup/page";
import Home from "@/app/page";
import Layout from "@/app/layout";
import { loadPATPage, profile } from "@/lib/backend";

vi.mock("@/auth", () => ({ signIn: vi.fn() }));
vi.mock("@/app/actions/logout", () => ({ logout: vi.fn() }));
vi.mock("@/lib/backend", () => ({ loadPATPage: vi.fn(), profile: vi.fn() }));
vi.mock("@/lib/config", () => ({
    config: () => ({ auth: { activity_seconds: 30 } }),
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({}),
    redirect: (path: string) => {
        throw new Error(path);
    },
}));

test("dashboard presents a chat composer and navigation to settings", async () => {
    vi.mocked(profile).mockResolvedValue({
        deadline: 123,
        response: Response.json({
            name: "Alice",
            email: "alice@example.invalid",
            role: "basic",
        }),
    });
    const page = renderToStaticMarkup(
        await Dashboard({ searchParams: Promise.resolve({}) })
    );
    expect(page).toContain("Message Xenon");
    expect(page).toContain('aria-label="Send message"');
    expect(page).toContain('disabled=""');
    const layout = renderToStaticMarkup(
        <DashboardLayout>
            <div />
        </DashboardLayout>
    );
    expect(layout).toContain('href="/dashboard/settings"');
    expect(layout).toContain('id="logout"');
});

test("settings preserves account controls and handles token loading errors", async () => {
    vi.mocked(profile).mockImplementation(async () => ({
        deadline: 123,
        response: Response.json({
            name: "Alice",
            email: "alice@example.invalid",
            role: "basic",
        }),
    }));
    vi.mocked(loadPATPage).mockResolvedValueOnce({
        now: 0,
        deadline: 0,
        response: new Response(null, { status: 403 }),
    });
    await expect(Settings()).rejects.toThrow("/login?expired=1");
    vi.mocked(loadPATPage).mockResolvedValueOnce({
        now: 0,
        deadline: 0,
        response: new Response(null, { status: 503 }),
    });
    await expect(Settings()).rejects.toThrow(
        "Could not load personal access tokens"
    );
    vi.mocked(loadPATPage).mockResolvedValueOnce({
        now: 0,
        deadline: 123,
        response: Response.json([]),
    });
    const page = renderToStaticMarkup(await Settings());
    expect(page).toContain("alice@example.invalid");
    expect(page).toContain("Personal access tokens");
    expect(page).toContain("Permanently delete my account");
    expect(() => PATPage()).toThrow("/dashboard/settings");
});

test("public navigation exposes login and registration and explains an expired session", async () => {
    const page = renderToStaticMarkup(
        <Layout>
            <Home />
        </Layout>
    );
    expect(page).toContain('href="/login"');
    expect(page).toContain('href="/signup"');
    expect(renderToStaticMarkup(<Signup />)).toContain("Continue to sign up");
    expect(
        renderToStaticMarkup(
            await Login({ searchParams: Promise.resolve({ expired: "1" }) })
        )
    ).toContain("Your session ended");
    expect(
        renderToStaticMarkup(await Login({ searchParams: Promise.resolve({}) }))
    ).not.toContain("Your session ended");
});

import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import Dashboard from "@/app/dashboard/page";
import PATPage from "@/app/dashboard/pats/page";
import Settings from "@/app/dashboard/settings/page";
import DashboardLayout from "@/app/dashboard/layout";
import AuthError from "@/app/auth/error/page";
import LandingPage from "@/app/page";
import { continueWithKeycloak } from "@/app/auth/actions";
import Layout from "@/app/layout";
import { loadPATPage, profile } from "@/lib/backend";
import { auth, signIn } from "@/auth";

vi.mock("@/auth", () => ({ auth: vi.fn(), signIn: vi.fn() }));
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

test("the signed-out root shows login and signup actions without starting Keycloak", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    const login = renderToStaticMarkup(
        await LandingPage({ searchParams: Promise.resolve({}) })
    );
    expect(login).toContain("Log in to Xenon");
    expect(login).toContain("Continue with Keycloak");
    expect(login).toContain('href="/?mode=signup"');
    expect(login).not.toContain('type="password"');
    const signup = renderToStaticMarkup(
        await LandingPage({ searchParams: Promise.resolve({ mode: "signup" }) })
    );
    expect(signup).toContain("Create your account");
    expect(signup).toContain('name="intent" value="signup"');
    expect(signIn).not.toHaveBeenCalled();
});

test("a valid session reaches the dashboard and an expired session can reauthenticate from the landing page", async () => {
    vi.mocked(auth).mockResolvedValue({ user: {} } as never);
    await expect(
        LandingPage({ searchParams: Promise.resolve({}) })
    ).rejects.toThrow("/dashboard");
    const page = renderToStaticMarkup(
        await LandingPage({ searchParams: Promise.resolve({ expired: "1" }) })
    );
    expect(page).toContain("Your session ended.");
    expect(page).toContain('name="intent" value="expired"');
    expect(signIn).not.toHaveBeenCalled();
});

test.each([
    ["login", undefined],
    ["signup", { prompt: "create" }],
    ["expired", { prompt: "login", max_age: "0" }],
    ["reauth", { prompt: "login" }],
])(
    "starts the Keycloak flow only on submission for %s",
    async (intent, params) => {
        const authorizationUrl = "https://identity.example.invalid/authorize";
        vi.mocked(signIn).mockResolvedValue(authorizationUrl);
        const form = new FormData();
        form.set("intent", intent);
        form.set("redirectTo", "https://unrelated.example.invalid");
        await expect(continueWithKeycloak(form)).rejects.toThrow(
            authorizationUrl
        );
        expect(signIn).toHaveBeenCalledWith(
            "keycloak",
            { redirect: false, redirectTo: "/dashboard" },
            params
        );
    }
);

test("failed starts return to the same action panel for retry", async () => {
    vi.mocked(signIn).mockRejectedValueOnce(new Error("Unavailable"));
    const form = new FormData();
    form.set("intent", "signup");
    await expect(continueWithKeycloak(form)).rejects.toThrow(
        "/auth/error?mode=signup"
    );
    const page = renderToStaticMarkup(
        <Layout>
            {await AuthError({
                searchParams: Promise.resolve({ mode: "signup" }),
            })}
        </Layout>
    );
    expect(page).toContain('role="alert"');
    expect(page).toContain('name="intent" value="signup"');
    expect(page).toContain("Continue with Keycloak");
});

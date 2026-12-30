import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import Dashboard from "@/app/dashboard/page";
import ProjectsPage from "@/app/dashboard/projects/page";
import PATPage from "@/app/dashboard/pats/page";
import Settings from "@/app/dashboard/settings/page";
import SettingsLayout from "@/app/dashboard/settings/layout";
import LLMConfigurationsPage from "@/app/dashboard/settings/llm-configurations/page";
import PersonalAccessTokensPage from "@/app/dashboard/settings/pats/page";
import DashboardLayout from "@/app/dashboard/layout";
import AuthError from "@/app/auth/error/page";
import LandingPage from "@/app/page";
import { continueWithKeycloak } from "@/app/auth/actions";
import Layout from "@/app/layout";
import { llmRequest, loadPATPage, profile } from "@/lib/backend";
import { auth, signIn } from "@/auth";

vi.mock("@/auth", () => ({ auth: vi.fn(), signIn: vi.fn() }));
vi.mock("@/app/actions/logout", () => ({ logout: vi.fn() }));
vi.mock("@/lib/backend", () => ({
    loadPATPage: vi.fn(),
    profile: vi.fn(),
    llmRequest: vi.fn(),
}));
vi.mock("@/lib/config", () => ({
    config: () => ({ auth: { activity_seconds: 30 } }),
}));
vi.mock("next/navigation", () => ({
    usePathname: () => "/dashboard/settings",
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
    expect(page).toContain('aria-label="User profile: Alice"');
    expect(page).toContain('aria-label="Send message"');
    expect(page).toContain('aria-haspopup="menu"');
    expect(page).toContain('disabled=""');
    const layout = renderToStaticMarkup(
        <DashboardLayout>
            <div />
        </DashboardLayout>
    );
    expect(layout).toContain('id="logout"');
});

test("settings groups account, models, and tokens behind shared navigation", async () => {
    vi.mocked(profile).mockImplementation(async () => ({
        deadline: 123,
        response: Response.json({
            name: "Alice",
            email: "alice@example.invalid",
            role: "basic",
        }),
    }));
    vi.mocked(loadPATPage).mockClear();
    const general = await Settings();
    const content = renderToStaticMarkup(general);
    expect(content).toContain("alice@example.invalid");
    expect(content).toContain("Delete my account");
    expect(content).not.toContain("Create token");
    expect(content).not.toContain("Add configuration");

    const shell = renderToStaticMarkup(
        await SettingsLayout({ children: general })
    );
    expect(shell).toContain('aria-label="Settings"');
    expect(shell).toContain('aria-label="Model configurations"');
    expect(shell).toContain('aria-label="Personal access tokens"');
    expect(shell).toContain('aria-label="Account"');
    expect(shell).toContain('aria-label="Back to chat"');
    expect(shell).toContain('aria-label="User profile: Alice"');
    expect(shell).toContain('href="/dashboard"');
    expect(shell).toContain('href="/dashboard/settings/llm-configurations"');
    expect(shell).toContain('href="/dashboard/settings/pats"');
    expect(shell).toContain('aria-current="page"');

    vi.mocked(llmRequest).mockResolvedValue(
        Response.json({ instructions: "Use numbered steps." })
    );
    const models = renderToStaticMarkup(await LLMConfigurationsPage());
    expect(models).toContain("Custom instructions");
    expect(models).toContain("Use numbered steps.");
    expect(models).toContain("Model configurations");
    expect(models).toContain("Add configuration");
    expect(vi.mocked(loadPATPage)).not.toHaveBeenCalled();
});

test("the token page handles expired sessions and token service failures", async () => {
    vi.mocked(loadPATPage)
        .mockResolvedValueOnce({
            now: 0,
            deadline: 0,
            response: new Response(null, { status: 403 }),
        })
        .mockResolvedValueOnce({
            now: 0,
            deadline: 0,
            response: new Response(null, { status: 503 }),
        })
        .mockResolvedValueOnce({
            now: 0,
            deadline: 123,
            response: Response.json([]),
        });
    await expect(PersonalAccessTokensPage()).rejects.toThrow(
        "/login?expired=1"
    );
    await expect(PersonalAccessTokensPage()).rejects.toThrow(
        "Could not load personal access tokens"
    );
    const page = renderToStaticMarkup(await PersonalAccessTokensPage());
    expect(page).toContain("Personal access tokens");
    expect(page).toContain("Create token");
    expect(() => PATPage()).toThrow("/dashboard/settings/pats");
});

test("the signed-out root shows only the Keycloak login action", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    const login = renderToStaticMarkup(
        await LandingPage({ searchParams: Promise.resolve({}) })
    );
    expect(login).toContain("Log in to Xenon");
    expect(login).toContain("Continue with Keycloak");
    expect(login).not.toContain("Sign up");
    expect(login).not.toContain('type="password"');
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
    ["signup", undefined],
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
    form.set("intent", "expired");
    await expect(continueWithKeycloak(form)).rejects.toThrow(
        "/auth/error?expired=1"
    );
    const page = renderToStaticMarkup(
        <Layout>
            {await AuthError({
                searchParams: Promise.resolve({ expired: "1" }),
            })}
        </Layout>
    );
    expect(page).toContain('role="alert"');
    expect(page).toContain('name="intent" value="expired"');
    expect(page).toContain("Continue with Keycloak");
});

test("projects starts behind authenticated dashboard navigation", async () => {
    vi.mocked(profile).mockResolvedValue({
        deadline: 123,
        response: Response.json({ name: "Alice" }),
    });
    const dashboard = renderToStaticMarkup(
        await Dashboard({ searchParams: Promise.resolve({}) })
    );
    expect(dashboard).toContain('href="/dashboard/projects"');
    const directory = renderToStaticMarkup(
        await ProjectsPage({ searchParams: Promise.resolve({}) })
    );
    expect(directory).toContain("Create project");
    const project = renderToStaticMarkup(
        await ProjectsPage({
            searchParams: Promise.resolve({ project: "proj_fixture" }),
        })
    );
    expect(project).toContain("All projects");
    expect(project).toContain("Loading project");
    expect(profile).toHaveBeenCalledWith("GET");
});

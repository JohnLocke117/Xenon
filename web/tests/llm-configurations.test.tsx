// @vitest-environment jsdom

import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { LLMConfigurations } from "@/app/dashboard/settings/llm-configurations";
import type { ActiveConfiguration, LLMConfiguration } from "@/lib/llm-client";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

test("saves a manual OpenRouter model and activates it separately", async () => {
    const configs: LLMConfiguration[] = [];
    let active: ActiveConfiguration = {
        configuration: null,
        switching_blocked: false,
    };
    const fetcher = vi.fn(async (path: string, request?: RequestInit) => {
        const body = request?.body
            ? JSON.parse(String(request.body))
            : undefined;
        if (path.endsWith("/providers"))
            return Response.json(["openrouter", "mock"]);
        if (path.endsWith("/models/openrouter"))
            return Response.json({ models: [], freshness: "unavailable" });
        if (path.endsWith("/test-connection"))
            return Response.json({ authenticated: true });
        if (path.endsWith("/configurations")) {
            if (request?.method === "POST") {
                const { api_key, ...fields } = body;
                expect(api_key).toBe("fixture-key");
                configs.push({
                    ...fields,
                    id: "saved",
                    has_credential: true,
                    version: 1,
                });
                return Response.json(configs[0], { status: 201 });
            }
            return Response.json(configs);
        }
        if (path.endsWith("/active")) {
            if (request?.method === "PUT") {
                active = {
                    configuration:
                        configs.find(
                            (item) => item.id === body.configuration_id
                        ) ?? null,
                    switching_blocked: false,
                };
            }
            return Response.json(active);
        }
        throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", fetcher);
    render(<LLMConfigurations />);
    await waitFor(() =>
        expect(
            (
                screen.getByRole("button", {
                    name: "New configuration",
                }) as HTMLButtonElement
            ).disabled
        ).toBe(false)
    );
    fireEvent.click(screen.getByRole("button", { name: "New configuration" }));
    fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "My model" },
    });
    fireEvent.change(screen.getByLabelText("API key"), {
        target: { value: "fixture-key" },
    });
    fireEvent.change(screen.getByLabelText("Model ID"), {
        target: { value: "vendor/manual" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText(/key authenticated/);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const activate = await screen.findByRole("button", { name: "Activate" });
    expect(active.configuration).toBeNull();
    fireEvent.click(activate);
    await screen.findByText("My model · Active");
    expect(active.configuration?.model).toBe("vendor/manual");
});

test("disables activation and clearing when the server reports a pending run", async () => {
    const first = {
        id: "one",
        name: "First",
        provider: "mock",
        model: "mock",
        has_credential: false,
    };
    const second = { ...first, id: "two", name: "Second" };
    vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string) => {
            if (path.endsWith("/providers")) return Response.json(["mock"]);
            if (path.endsWith("/models/openrouter"))
                return Response.json({ models: [], freshness: "unavailable" });
            if (path.endsWith("/configurations"))
                return Response.json([first, second]);
            return Response.json({
                configuration: first,
                switching_blocked: true,
            });
        })
    );
    render(<LLMConfigurations />);
    await screen.findByText(/Wait for your chat response/);
    expect(
        (screen.getByRole("button", { name: "Clear" }) as HTMLButtonElement)
            .disabled
    ).toBe(true);
    expect(
        (screen.getByRole("button", { name: "Activate" }) as HTMLButtonElement)
            .disabled
    ).toBe(true);
});

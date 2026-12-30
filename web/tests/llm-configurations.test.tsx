// @vitest-environment jsdom

import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { LLMConfigurations } from "@/app/dashboard/settings/llm-configurations";
import { CustomInstructions } from "@/app/dashboard/settings/custom-instructions";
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
                    name: "Add configuration",
                }) as HTMLButtonElement
            ).disabled
        ).toBe(false)
    );
    const add = screen.getByRole("button", { name: "Add configuration" });
    expect(screen.getByText("Connect your first model")).toBeDefined();
    fireEvent.click(add);
    const dialog = screen.getByRole("dialog", { name: "New configuration" });
    expect(document.activeElement).toBe(
        within(dialog).getByLabelText("Configuration name")
    );
    fireEvent.change(screen.getByLabelText("Configuration name"), {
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
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    const activate = await screen.findByRole("button", { name: "Activate" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(add));
    expect(active.configuration).toBeNull();
    fireEvent.click(activate);
    await screen.findByText("Active");
    expect(active.configuration?.model).toBe("vendor/manual");
    expect(screen.getByRole("button", { name: "Add configuration" })).toBe(add);
    expect(
        screen.getByRole<HTMLButtonElement>("button", {
            name: "Delete My model",
        }).disabled
    ).toBe(true);
    const deactivate = screen.getByRole("button", { name: "Deactivate" });
    await waitFor(() =>
        expect((deactivate as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(deactivate);
    await screen.findByText("Configuration deactivated.");
    await waitFor(() => expect(screen.queryByText("Active")).toBeNull());
    expect(active.configuration).toBeNull();
});

test("disables activation and deactivation when the server reports a pending run", async () => {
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
        (
            screen.getByRole("button", {
                name: "Deactivate",
            }) as HTMLButtonElement
        ).disabled
    ).toBe(true);
    expect(
        (screen.getByRole("button", { name: "Activate" }) as HTMLButtonElement)
            .disabled
    ).toBe(true);
});

test("cancels the editor and keeps a failed create open for retry", async () => {
    let respond!: (response: Response) => void;
    const fetcher = vi.fn(async (path: string, request?: RequestInit) => {
        if (path.endsWith("/providers")) return Response.json(["mock"]);
        if (path.endsWith("/models/openrouter"))
            return Response.json({ models: [], freshness: "unavailable" });
        if (path.endsWith("/active"))
            return Response.json({
                configuration: null,
                switching_blocked: false,
            });
        if (request?.method === "POST")
            return new Promise<Response>((resolve) => {
                respond = resolve;
            });
        return Response.json([]);
    });
    vi.stubGlobal("fetch", fetcher);
    render(<LLMConfigurations />);
    await screen.findByText("Connect your first model");
    const add = screen.getByRole("button", { name: "Add configuration" });
    fireEvent.click(add);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(add));

    fireEvent.click(add);
    const dialog = screen.getByRole("dialog");
    const name =
        within(dialog).getByLabelText<HTMLInputElement>("Configuration name");
    const create = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "Create",
    });
    fireEvent.click(create);
    expect(name.validity.valueMissing).toBe(true);
    expect(
        fetcher.mock.calls.some(([, request]) => request?.method === "POST")
    ).toBe(false);
    fireEvent.change(name, { target: { value: "Retry me" } });
    fireEvent.click(create);
    expect(create.disabled).toBe(true);
    expect(within(dialog).getByRole("status").textContent).toBe(
        "Saving configuration…"
    );
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog.isConnected).toBe(true);

    await act(async () =>
        respond(Response.json({ detail: "Save failed." }, { status: 422 }))
    );
    expect(within(dialog).getByRole("alert").textContent).toBe("Save failed.");
    expect(name.value).toBe("Retry me");
    expect(create.disabled).toBe(false);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(add));
});

test("edits with the saved version and closes when the post-save refresh fails", async () => {
    const configuration: LLMConfiguration = {
        id: "saved",
        name: "Original",
        description: null,
        provider: "openrouter",
        model: "vendor/manual",
        parameters: { temperature: 0, max_output_tokens: 1024 },
        has_credential: true,
        version: 2,
    };
    let patched = false;
    vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string, request?: RequestInit) => {
            if (path.endsWith("/providers"))
                return Response.json(["openrouter"]);
            if (path.endsWith("/models/openrouter"))
                return Response.json({ models: [], freshness: "unavailable" });
            if (path.endsWith("/active"))
                return Response.json({
                    configuration: null,
                    switching_blocked: false,
                });
            if (request?.method === "PATCH") {
                expect(path).toContain("/configurations/saved");
                expect(JSON.parse(String(request.body))).toEqual({
                    name: "Edited",
                    description: null,
                    model: "vendor/manual",
                    parameters: configuration.parameters,
                    version: 2,
                });
                patched = true;
                return Response.json({
                    ...configuration,
                    name: "Edited",
                    version: 3,
                });
            }
            return patched
                ? new Response(null, { status: 503 })
                : Response.json([configuration]);
        })
    );
    render(<LLMConfigurations />);
    const edit = await screen.findByRole("button", { name: "Edit Original" });
    expect(screen.getByText("Temperature 0")).toBeDefined();
    fireEvent.click(edit);
    const dialog = screen.getByRole("dialog", { name: "Edit configuration" });
    expect(within(dialog).queryByLabelText("API key")).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Configuration name"), {
        target: { value: "Edited" },
    });
    fireEvent.click(
        within(dialog).getByRole("button", { name: "Save changes" })
    );
    await screen.findByRole("heading", { name: "Edited" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(edit));
    expect(screen.getByRole("alert").textContent).toMatch(
        /saved.*could not refresh/
    );
});

test("deletes from either trash icon and keeps editor changes when confirmation is cancelled", async () => {
    const configuration: LLMConfiguration = {
        id: "saved",
        name: "Work",
        description: null,
        provider: "openrouter",
        model: "vendor/manual",
        parameters: { temperature: null, max_output_tokens: null },
        has_credential: true,
        version: 1,
    };
    let deleted = false;
    const fetcher = vi.fn(async (path: string, request?: RequestInit) => {
        if (path.endsWith("/providers")) return Response.json(["openrouter"]);
        if (path.endsWith("/models/openrouter"))
            return Response.json({ models: [], freshness: "unavailable" });
        if (path.endsWith("/active"))
            return Response.json({
                configuration: null,
                switching_blocked: false,
            });
        if (request?.method === "DELETE") {
            expect(path).toBe("/api/llm/configurations/saved");
            deleted = true;
            return new Response(null, { status: 204 });
        }
        if (path.endsWith("/saved/credential")) {
            expect(request?.method).toBe("PUT");
            expect(JSON.parse(String(request?.body))).toEqual({
                api_key: "replacement-fixture",
            });
            return Response.json(configuration);
        }
        return Response.json(deleted ? [] : [configuration]);
    });
    vi.stubGlobal("fetch", fetcher);
    render(<LLMConfigurations />);
    const trash = await screen.findByRole("button", { name: "Delete Work" });
    expect(
        screen.getByRole("button", { name: "Replace API key for Work" })
    ).toBeTruthy();
    fireEvent.click(trash);
    const confirmation = () =>
        within(screen.getByRole("dialog", { name: "Delete configuration?" }));
    expect(
        screen.queryByRole("dialog", { name: "Edit configuration" })
    ).toBeNull();
    fireEvent.click(confirmation().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(trash));
    expect(deleted).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Edit Work" }));
    const editor = within(
        screen.getByRole("dialog", { name: "Edit configuration" })
    );
    const name = editor.getByLabelText<HTMLInputElement>("Configuration name");
    fireEvent.change(name, { target: { value: "Unsaved name" } });
    const editorTrash = editor.getByRole("button", { name: "Delete Work" });
    fireEvent.click(editorTrash);
    fireEvent.click(confirmation().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(editorTrash));
    expect(name.value).toBe("Unsaved name");

    fireEvent.click(editor.getByRole("button", { name: "Replace key" }));
    const replacement = within(
        screen.getByRole("dialog", { name: "Replace API key" })
    );
    fireEvent.change(replacement.getByLabelText("New API key"), {
        target: { value: "replacement-fixture" },
    });
    fireEvent.click(replacement.getByRole("button", { name: "Replace key" }));
    await editor.findByText("API key replaced.");
    expect(name.value).toBe("Unsaved name");

    fireEvent.click(editorTrash);
    fireEvent.click(
        confirmation().getByRole("button", { name: "Delete configuration" })
    );
    await screen.findByText("Connect your first model");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleted).toBe(true);
    await waitFor(() =>
        expect(document.activeElement).toBe(
            screen.getByRole("button", { name: "Add configuration" })
        )
    );
});

test("saves and clears account instructions from model settings", async () => {
    const fetcher = vi.fn(async (_path: string, request?: RequestInit) => {
        const { instructions } = JSON.parse(String(request?.body));
        return Response.json({ instructions: instructions.trim() || null });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<CustomInstructions initialValue="" />);

    const field = screen.getByRole("textbox", { name: "Instructions" });
    const save = screen.getByRole("button", { name: "Save instructions" });
    fireEvent.change(field, { target: { value: "Use numbered steps." } });
    fireEvent.click(save);
    expect(await screen.findByRole("status")).toHaveProperty(
        "textContent",
        "Instructions saved."
    );
    expect(fetcher).toHaveBeenCalledWith("/api/llm/instructions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instructions: "Use numbered steps." }),
    });

    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(save);
    expect(await screen.findByRole("status")).toHaveProperty(
        "textContent",
        "Instructions cleared."
    );
});

test.each([
    [401, "Sign in again to save your instructions."],
    [403, "Sign in again to save your instructions."],
    [503, "Custom instructions could not be saved."],
    [null, "Custom instructions could not be saved."],
] as const)(
    "keeps the instruction draft after a failed save (%s)",
    async (status, message) => {
        const fetcher = vi.fn<typeof fetch>();
        if (status === null)
            fetcher.mockRejectedValueOnce(new Error("offline"));
        else fetcher.mockResolvedValueOnce(new Response(null, { status }));
        fetcher.mockResolvedValueOnce(
            Response.json({ instructions: "My draft" })
        );
        vi.stubGlobal("fetch", fetcher);
        render(<CustomInstructions initialValue="Previous instructions" />);

        const field = screen.getByRole<HTMLInputElement>("textbox", {
            name: "Instructions",
        });
        fireEvent.change(field, { target: { value: "My draft" } });
        fireEvent.click(
            screen.getByRole("button", { name: "Save instructions" })
        );
        expect(await screen.findByRole("alert")).toHaveProperty(
            "textContent",
            message
        );
        expect(field.value).toBe("My draft");
        fireEvent.click(
            screen.getByRole("button", { name: "Save instructions" })
        );
        expect(await screen.findByRole("status")).toHaveProperty(
            "textContent",
            "Instructions saved."
        );
        expect(screen.queryByRole("alert")).toBeNull();
    }
);

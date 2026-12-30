// @vitest-environment jsdom

import {
    cleanup,
    fireEvent,
    render,
    screen,
    within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ProjectWorkspace } from "@/app/dashboard/projects/project-workspace";
import { MoveChatDialog } from "@/app/dashboard/projects/move-chat-dialog";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const id = "proj_01988150ab0070008000000000000001";
const project = { id, name: "Research", instructions: "Use examples." };
const chat = {
    id: "chat_01988150ab0070008000000000000002",
    title: "Saved chat",
    leaf_id: null,
    project_id: id,
    archived_at: null,
    revision: 2,
};
const page = { items: [project], next_cursor: null };

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

test("creates a project from the dashboard and opens its detail page", async () => {
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(page))
        .mockResolvedValueOnce(Response.json(project, { status: 201 }));
    vi.stubGlobal("fetch", fetcher);
    render(<ProjectWorkspace projectId={null} />);
    expect(
        await screen.findByRole("link", { name: project.name })
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), {
        target: { value: "Research" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await vi.waitFor(() =>
        expect(router.push).toHaveBeenCalledWith(
            "/dashboard/projects?project=" + id
        )
    );
    expect(fetcher).toHaveBeenLastCalledWith("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"name":"Research"}',
    });
});

test("edits project instructions, lists its chats, and deletes the project", async () => {
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(project))
        .mockResolvedValueOnce(
            Response.json({ items: [chat], next_cursor: null })
        )
        .mockResolvedValueOnce(
            Response.json({ ...project, instructions: "Show sources." })
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    render(<ProjectWorkspace projectId={id} />);
    const input = await screen.findByRole("textbox", {
        name: "Project instructions",
    });
    expect(input).toHaveProperty("value", "Use examples.");
    expect(
        screen.getByRole("link", { name: "Saved chat" }).getAttribute("href")
    ).toBe("/dashboard?chat=" + chat.id);
    fireEvent.change(input, { target: { value: "Show sources." } });
    fireEvent.click(screen.getByRole("button", { name: "Save project" }));
    expect(await screen.findByRole("status")).toHaveProperty(
        "textContent",
        "Project saved."
    );
    expect(fetcher).toHaveBeenLastCalledWith(
        "/api/projects/" + id,
        expect.objectContaining({
            method: "PATCH",
            body: '{"name":"Research","instructions":"Show sources."}',
        })
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
    const dialog = await screen.findByRole("dialog", {
        name: "Delete project?",
    });
    fireEvent.click(
        within(dialog).getByRole("button", { name: "Delete project" })
    );
    await vi.waitFor(() =>
        expect(router.push).toHaveBeenCalledWith("/dashboard/projects")
    );
});

test.each([
    [null, id, id],
    [id, "personal", null],
] as const)(
    "moves a chat from %s to %s",
    async (current, destination, expected) => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(page)));
        const onMove = vi.fn();
        render(
            <MoveChatDialog
                chat={{ ...chat, project_id: current }}
                opener={document.createElement("button")}
                busy={false}
                error=""
                onMove={onMove}
                onClose={vi.fn()}
            />
        );
        await screen.findByRole("option", { name: project.name });
        fireEvent.change(
            screen.getByRole("combobox", { name: "Destination" }),
            {
                target: { value: destination },
            }
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Move conversation" })
        );
        expect(onMove).toHaveBeenCalledExactlyOnceWith(expected);
    }
);

test("loads more project conversations and creates a chat in the selected project", async () => {
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(project))
        .mockResolvedValueOnce(
            Response.json({ items: [], next_cursor: "next" })
        )
        .mockResolvedValueOnce(
            Response.json({
                items: [{ ...chat, archived_at: "2026-12-30" }],
                next_cursor: null,
            })
        )
        .mockResolvedValueOnce(Response.json(chat, { status: 201 }));
    vi.stubGlobal("fetch", fetcher);
    render(<ProjectWorkspace projectId={id} />);
    fireEvent.click(
        await screen.findByRole("button", { name: "More conversations" })
    );
    expect(await screen.findByText("Archived")).toBeTruthy();
    expect(fetcher).toHaveBeenLastCalledWith(
        expect.stringContaining("cursor=next"),
        expect.anything()
    );

    fireEvent.click(
        screen.getByRole("button", { name: "New chat in project" })
    );
    await vi.waitFor(() =>
        expect(router.push).toHaveBeenCalledWith("/dashboard?chat=" + chat.id)
    );
    expect(fetcher).toHaveBeenLastCalledWith(
        "/api/chats",
        expect.objectContaining({
            method: "POST",
            body: JSON.stringify({ project_id: id }),
        })
    );
});

test("loads more projects and retains the project name on a failed create", async () => {
    const more = { id: id.slice(0, -1) + "3", name: "Planning" };
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ ...page, next_cursor: id }))
        .mockResolvedValueOnce(
            Response.json({ items: [more], next_cursor: null })
        )
        .mockResolvedValueOnce(
            Response.json({ detail: "Could not save." }, { status: 503 })
        );
    vi.stubGlobal("fetch", fetcher);
    render(<ProjectWorkspace projectId={null} />);
    fireEvent.click(
        await screen.findByRole("button", { name: "More projects" })
    );
    expect(await screen.findByRole("link", { name: more.name })).toBeTruthy();
    const input = screen.getByRole("textbox", { name: "Project name" });
    fireEvent.change(input, { target: { value: "Draft project" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
        "textContent",
        "Could not save."
    );
    expect(input).toHaveProperty("value", "Draft project");
    expect(router.push).not.toHaveBeenCalled();
});

test("can unassign a chat when the project list is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const move = vi.fn();
    render(
        <MoveChatDialog
            chat={chat}
            opener={document.createElement("button")}
            busy={false}
            error=""
            onMove={move}
            onClose={vi.fn()}
        />
    );
    expect(await screen.findByRole("alert")).toHaveProperty(
        "textContent",
        "Projects could not be loaded."
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Destination" }), {
        target: { value: "personal" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Move conversation" }));
    expect(move).toHaveBeenCalledExactlyOnceWith(null);
});

import { requireChatResponse } from "./chat-client";

export type ProjectSummary = { id: string; name: string };
export type Project = ProjectSummary & { instructions: string | null };
type ProjectPage = { items: ProjectSummary[]; next_cursor: string | null };

async function projectFetch(path: string, options?: RequestInit) {
    const response = await fetch("/api/projects" + path, options);
    return requireChatResponse(response);
}

export async function listProjects(
    cursor?: string,
    signal?: AbortSignal
): Promise<ProjectPage> {
    const query = new URLSearchParams();
    if (cursor) query.set("cursor", cursor);
    return (await projectFetch("?" + query, { signal })).json();
}

export async function getProject(
    id: string,
    signal: AbortSignal
): Promise<Project> {
    return (await projectFetch("/" + id, { signal })).json();
}

export async function saveProject(
    values: { name: string; instructions?: string },
    id?: string
): Promise<Project> {
    return (
        await projectFetch(id ? "/" + id : "", {
            method: id ? "PATCH" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(values),
        })
    ).json();
}

export async function deleteProject(id: string) {
    await projectFetch("/" + id, { method: "DELETE" });
}

export function projectHref(id: string) {
    return "/dashboard/projects?project=" + encodeURIComponent(id);
}

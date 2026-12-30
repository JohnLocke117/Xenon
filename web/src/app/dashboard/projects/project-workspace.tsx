"use client";

import { Button, Dialog, TextArea, TextField } from "@johnlocke117/compass-ui";
import { ArrowLeft, Folder, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import {
    chatFetch,
    readChat,
    readChatList,
    type SavedChat,
} from "@/lib/chat-client";
import {
    deleteProject,
    getProject,
    listProjects,
    projectHref,
    saveProject,
    type Project,
    type ProjectSummary,
} from "@/lib/project-client";

function detail(error: unknown) {
    return error instanceof Error ? error.message : "Projects are unavailable.";
}

export function ProjectWorkspace({ projectId }: { projectId: string | null }) {
    return (
        <main className="mx-auto min-h-dvh w-full max-w-4xl px-5 py-8 sm:px-10">
            <Link
                className="mb-8 inline-flex items-center gap-2 rounded-control p-2 text-sm hover:bg-accent"
                href={projectId ? "/dashboard/projects" : "/dashboard"}
            >
                <ArrowLeft size={16} aria-hidden />
                {projectId ? "All projects" : "Back to chat"}
            </Link>
            {projectId ? (
                <ProjectDetail id={projectId} />
            ) : (
                <ProjectDirectory />
            )}
        </main>
    );
}

function ProjectDirectory() {
    const router = useRouter();
    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [name, setName] = useState("");
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState("");

    useEffect(() => {
        const request = new AbortController();
        void listProjects(undefined, request.signal)
            .then((page) => {
                setProjects(page.items);
                setCursor(page.next_cursor);
            })
            .catch((error: unknown) => {
                if (!request.signal.aborted) setProblem(detail(error));
            })
            .finally(() => {
                if (!request.signal.aborted) setLoading(false);
            });
        return () => request.abort();
    }, []);

    async function more() {
        if (!cursor) return;
        setLoading(true);
        setProblem("");
        try {
            const page = await listProjects(cursor);
            setProjects((items) => [...items, ...page.items]);
            setCursor(page.next_cursor);
        } catch (error) {
            setProblem(detail(error));
        } finally {
            setLoading(false);
        }
    }

    async function create(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!name.trim() || busy) return;
        setBusy(true);
        setProblem("");
        try {
            const project = await saveProject({ name });
            router.push(projectHref(project.id));
        } catch (error) {
            setProblem(detail(error));
            setBusy(false);
        }
    }

    return (
        <section className="space-y-8">
            <h1 className="font-editorial text-4xl">Projects</h1>
            <form
                className="flex max-w-xl flex-wrap items-end gap-3"
                onSubmit={create}
            >
                <TextField
                    label="Project name"
                    value={name}
                    maxLength={120}
                    required
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                />
                <Button type="submit" disabled={busy || !name.trim()}>
                    Create project
                </Button>
            </form>
            {problem && <p role="alert">{problem}</p>}
            {loading && <p role="status">Loading projects…</p>}
            {!loading && !problem && !projects.length && (
                <p>No projects yet.</p>
            )}
            <ul className="divide-y">
                {projects.map((project) => (
                    <li key={project.id}>
                        <Link
                            className="flex items-center gap-3 rounded-control px-3 py-4 hover:bg-accent"
                            href={projectHref(project.id)}
                        >
                            <Folder size={18} aria-hidden />
                            <span className="wrap-anywhere">
                                {project.name}
                            </span>
                        </Link>
                    </li>
                ))}
            </ul>
            {cursor && (
                <Button
                    appearance="secondary"
                    disabled={loading}
                    onClick={() => void more()}
                >
                    More projects
                </Button>
            )}
        </section>
    );
}

async function projectChats(id: string, cursor?: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ project_id: id, archive: "all" });
    if (cursor) query.set("cursor", cursor);
    return readChatList(
        await (await chatFetch("?" + query, { signal })).json()
    );
}

function ProjectDetail({ id }: { id: string }) {
    const router = useRouter();
    const [project, setProject] = useState<Project | null>(null);
    const [chats, setChats] = useState<SavedChat[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [name, setName] = useState("");
    const [instructions, setInstructions] = useState("");
    const [busy, setBusy] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [problem, setProblem] = useState("");
    const [notice, setNotice] = useState("");

    useEffect(() => {
        const request = new AbortController();
        void Promise.all([
            getProject(id, request.signal),
            projectChats(id, undefined, request.signal),
        ])
            .then(([saved, page]) => {
                setProject(saved);
                setName(saved.name);
                setInstructions(saved.instructions ?? "");
                setChats(page.items);
                setCursor(page.next_cursor);
            })
            .catch((error: unknown) => {
                if (!request.signal.aborted) setProblem(detail(error));
            });
        return () => request.abort();
    }, [id]);

    async function run(operation: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setProblem("");
        setNotice("");
        try {
            await operation();
        } catch (error) {
            setProblem(detail(error));
        } finally {
            setBusy(false);
        }
    }

    if (!project)
        return problem ? (
            <p role="alert">{problem}</p>
        ) : (
            <p role="status">Loading project…</p>
        );

    return (
        <section className="space-y-8">
            <h1 className="font-editorial text-4xl wrap-anywhere">
                {project.name}
            </h1>
            {problem && !deleting && <p role="alert">{problem}</p>}
            {notice && <p role="status">{notice}</p>}
            <section className="space-y-4 border-b pb-8">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="font-editorial text-2xl">Conversations</h2>
                    <Button
                        disabled={busy}
                        onClick={() =>
                            void run(async () => {
                                const response = await chatFetch("", {
                                    method: "POST",
                                    headers: {
                                        "Content-Type": "application/json",
                                    },
                                    body: JSON.stringify({ project_id: id }),
                                });
                                const chat = readChat(await response.json());
                                router.push("/dashboard?chat=" + chat.id);
                            })
                        }
                    >
                        <Plus size={16} aria-hidden /> New chat in project
                    </Button>
                </div>
                {!chats.length && <p>No conversations in this project yet.</p>}
                <ul className="divide-y">
                    {chats.map((chat) => (
                        <li key={chat.id}>
                            <Link
                                className="flex items-center justify-between gap-3 rounded-control px-3 py-3 hover:bg-accent"
                                href={"/dashboard?chat=" + chat.id}
                            >
                                <span className="wrap-anywhere">
                                    {chat.title}
                                </span>
                                {chat.archived_at && (
                                    <span className="text-sm">Archived</span>
                                )}
                            </Link>
                        </li>
                    ))}
                </ul>
                {cursor && (
                    <Button
                        appearance="secondary"
                        disabled={busy}
                        onClick={() =>
                            void run(async () => {
                                const page = await projectChats(id, cursor);
                                setChats((items) => [...items, ...page.items]);
                                setCursor(page.next_cursor);
                            })
                        }
                    >
                        More conversations
                    </Button>
                )}
            </section>
            <form
                className="max-w-xl space-y-4"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (!name.trim()) return;
                    void run(async () => {
                        const saved = await saveProject(
                            { name, instructions },
                            id
                        );
                        setProject(saved);
                        setName(saved.name);
                        setInstructions(saved.instructions ?? "");
                        setNotice("Project saved.");
                    });
                }}
            >
                <h2 className="font-editorial text-2xl">Project settings</h2>
                <TextField
                    label="Project name"
                    value={name}
                    maxLength={120}
                    required
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                />
                <TextArea
                    label="Project instructions"
                    value={instructions}
                    maxLength={4000}
                    rows={5}
                    disabled={busy}
                    onChange={(event) => setInstructions(event.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                    Project instructions take precedence over account defaults
                    in this project.
                </p>
                <Button
                    type="submit"
                    disabled={
                        busy ||
                        !name.trim() ||
                        (name === project.name &&
                            instructions === (project.instructions ?? ""))
                    }
                >
                    Save project
                </Button>
            </form>
            <Dialog.Root
                open={deleting}
                onOpenChange={(open) => {
                    if (!busy) {
                        setProblem("");
                        setDeleting(open);
                    }
                }}
            >
                <Dialog.Trigger>
                    <Button
                        intent="destructive"
                        appearance="secondary"
                        disabled={busy}
                    >
                        Delete project
                    </Button>
                </Dialog.Trigger>
                <Dialog.Content
                    heading="Delete project?"
                    dismissLabel="Close delete project dialog"
                >
                    <p>
                        Its conversations will return to your personal
                        workspace.
                    </p>
                    {problem && <p role="alert">{problem}</p>}
                    <div className="mt-6 flex flex-wrap justify-end gap-2">
                        <Button
                            appearance="secondary"
                            disabled={busy}
                            onClick={() => setDeleting(false)}
                        >
                            Cancel
                        </Button>
                        <Button
                            intent="destructive"
                            disabled={busy}
                            onClick={() =>
                                void run(async () => {
                                    await deleteProject(id);
                                    router.push("/dashboard/projects");
                                })
                            }
                        >
                            Delete project
                        </Button>
                    </div>
                </Dialog.Content>
            </Dialog.Root>
        </section>
    );
}

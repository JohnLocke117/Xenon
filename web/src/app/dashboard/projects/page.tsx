import { profile } from "@/lib/backend";
import { config } from "@/lib/config";
import { Activity } from "../activity";
import { ProjectWorkspace } from "./project-workspace";

export const metadata = { title: "Projects | Xenon" };

export default async function ProjectsPage({
    searchParams,
}: {
    searchParams: Promise<{ project?: string | string[] }>;
}) {
    const { deadline } = await profile("GET");
    const selected = (await searchParams).project;
    const projectId = typeof selected === "string" ? selected : null;
    return (
        <>
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <ProjectWorkspace key={projectId} projectId={projectId} />
        </>
    );
}

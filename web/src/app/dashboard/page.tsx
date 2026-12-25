import { profile } from "@/lib/backend";
import { config } from "@/lib/config";
import { Chat } from "./chat";
import { Activity } from "./activity";

export default async function DashboardPage({
    searchParams,
}: {
    searchParams: Promise<{ chat?: string | string[] }>;
}) {
    const { deadline } = await profile("GET");
    const selected = (await searchParams)?.chat;
    return (
        <>
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <Chat
                initialChatId={typeof selected === "string" ? selected : null}
            />
        </>
    );
}

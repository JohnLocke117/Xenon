import { profile } from "@/lib/backend";
import { config } from "@/lib/config";
import type { XenonUser } from "@/types/xenon";
import { Chat } from "./chat";
import { Activity } from "./activity";

export default async function DashboardPage({
    searchParams,
}: {
    searchParams: Promise<{ chat?: string | string[] }>;
}) {
    const { response, deadline } = await profile("GET");
    const user: XenonUser = await response.json();
    const selected = (await searchParams)?.chat;
    return (
        <>
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <Chat
                profileName={user.name}
                initialChatId={typeof selected === "string" ? selected : null}
            />
        </>
    );
}

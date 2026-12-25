import { profile } from "@/lib/backend";
import { config } from "@/lib/config";
import { ActiveLLM } from "./active-llm";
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
        <main className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8">
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <ActiveLLM />
            <Chat
                initialChatId={typeof selected === "string" ? selected : null}
            />
        </main>
    );
}

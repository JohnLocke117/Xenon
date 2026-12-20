import { MessageSquare } from "lucide-react";
import { profile } from "@/lib/backend";
import { config } from "@/lib/config";
import { Chat } from "./chat";
import { Activity } from "./activity";

export default async function DashboardPage() {
    const { deadline } = await profile("GET");
    return (
        <main className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-5 py-16 sm:min-h-[calc(100vh-4rem)]">
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <div className="w-full max-w-2xl text-center">
                <div className="mx-auto mb-6 flex size-12 items-center justify-center rounded-xl border bg-card text-muted-foreground">
                    <MessageSquare size={21} aria-hidden="true" />
                </div>
                <p className="mb-3 text-xs font-semibold tracking-[0.18em] text-muted-foreground uppercase">
                    Your workspace
                </p>
                <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
                    What&apos;s on your mind?
                </h1>
                <p className="mt-3 text-sm text-muted-foreground">
                    Your space for ideas, questions, and conversations.
                </p>
                <Chat />
            </div>
        </main>
    );
}

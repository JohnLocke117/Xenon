import { ArrowUp, MessageSquare } from "lucide-react";
import { profile } from "@/lib/backend";
import { config } from "@/lib/config";
import { Button } from "@/components/ui/button";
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
                <div className="mt-10 rounded-xl border bg-card p-3 text-left shadow-xl shadow-black/10">
                    <label htmlFor="chat-composer" className="sr-only">
                        Message Xenon
                    </label>
                    <textarea
                        id="chat-composer"
                        disabled
                        placeholder="Ask Xenon anything..."
                        className="min-h-24 w-full resize-none bg-transparent p-2 text-sm outline-none placeholder:text-muted-foreground disabled:opacity-70"
                    />
                    <div className="flex items-center justify-between border-t pt-3">
                        <span className="px-2 text-xs text-muted-foreground">
                            Chat is coming soon
                        </span>
                        <Button disabled size="sm" aria-label="Send message">
                            <ArrowUp size={16} aria-hidden="true" />
                        </Button>
                    </div>
                </div>
            </div>
        </main>
    );
}

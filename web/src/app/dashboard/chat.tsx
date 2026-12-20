"use client";

import { createCodePlugin } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { ArrowUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Streamdown } from "streamdown";
import { Button } from "@/components/ui/button";

const markdownPlugins = {
    code: createCodePlugin({ themes: ["github-dark", "github-dark"] }),
    math: createMathPlugin({ singleDollarTextMath: true }),
};
const unsupportedMarkdownElements = ["img"];

type Message = { role: "user" | "assistant"; content: string };
type StreamEvent =
    | { type: "start" }
    | { type: "delta"; text: string }
    | { type: "done"; finish_reason: "stop" | "length" }
    | { type: "error"; problem: { detail: string } };

async function* readEvents(body: NonNullable<Response["body"]>) {
    let pending = "";
    const reader = body.getReader();
    const decoder = new TextDecoder();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            pending += decoder.decode(value, { stream: true });
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) {
                if (line) yield JSON.parse(line) as StreamEvent;
            }
        }
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

export function Chat() {
    const router = useRouter();
    const [messages, setMessages] = useState<Message[]>([]);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const active = useRef<AbortController | null>(null);

    useEffect(() => () => active.current?.abort(), []);

    async function send(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const content = draft.trim();
        if (!content || active.current) return;

        const transcript: Message[] = [...messages, { role: "user", content }];
        const controller = new AbortController();
        active.current = controller;
        setBusy(true);
        setDraft("");
        setNotice("");
        setMessages(transcript);
        let reply = "";

        try {
            const response = await fetch("/api/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    messages: transcript.slice(-40),
                    stream: true,
                }),
                signal: controller.signal,
            });
            if (response.status === 401) {
                router.replace("/login?expired=1");
                return;
            }
            if (!response.ok) {
                const problem = await response.json().catch(() => null);
                throw new Error(problem?.detail ?? "Chat is unavailable.");
            }
            if (!response.body)
                throw new Error("No response stream was received.");
            for await (const update of readEvents(response.body)) {
                if (update.type === "delta") {
                    reply += update.text;
                    setMessages([
                        ...transcript,
                        { role: "assistant", content: reply },
                    ]);
                } else if (update.type === "done") {
                    if (!reply)
                        setNotice("The model returned an empty response.");
                    else if (update.finish_reason === "length")
                        setNotice("The response was truncated.");
                    return;
                } else if (update.type === "error") {
                    throw new Error(update.problem.detail);
                }
            }
            throw new Error("The response ended early.");
        } catch (error: unknown) {
            if (controller.signal.aborted) setNotice("Response stopped.");
            else
                setNotice(
                    error instanceof Error
                        ? error.message
                        : "Chat is unavailable."
                );
        } finally {
            active.current = null;
            setBusy(false);
        }
    }

    return (
        <div className="mt-10 text-left">
            {messages.length > 0 && (
                <ol aria-label="Chat messages" className="mb-5 space-y-3">
                    {messages.map((message, index) => (
                        <li
                            key={index}
                            className="rounded-xl border bg-card p-4 text-sm"
                        >
                            <p className="mb-1 font-medium">
                                {message.role === "user" ? "You" : "Assistant"}
                            </p>
                            {message.role === "assistant" ? (
                                <Streamdown
                                    className="min-w-0 wrap-anywhere overflow-x-auto"
                                    plugins={markdownPlugins}
                                    isAnimating={
                                        busy && index === messages.length - 1
                                    }
                                    skipHtml
                                    disallowedElements={
                                        unsupportedMarkdownElements
                                    }
                                >
                                    {message.content}
                                </Streamdown>
                            ) : (
                                <p className="whitespace-pre-wrap wrap-anywhere">
                                    {message.content}
                                </p>
                            )}
                        </li>
                    ))}
                </ol>
            )}
            <form
                onSubmit={send}
                className="rounded-xl border bg-card p-3 shadow-xl shadow-black/10"
            >
                <label htmlFor="chat-composer" className="sr-only">
                    Message Xenon
                </label>
                <textarea
                    id="chat-composer"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    maxLength={16_000}
                    placeholder="Ask Xenon anything..."
                    className="min-h-24 w-full resize-y rounded bg-transparent p-2 text-sm placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
                <div className="flex items-center justify-between gap-2 border-t pt-3">
                    <span
                        role="status"
                        className="px-2 text-xs text-muted-foreground"
                    >
                        {notice || (busy ? "Generating response…" : "")}
                    </span>
                    {busy ? (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => active.current?.abort()}
                        >
                            Stop
                        </Button>
                    ) : (
                        <Button
                            type="submit"
                            size="sm"
                            disabled={!draft.trim()}
                            aria-label="Send message"
                        >
                            <ArrowUp size={16} aria-hidden="true" />
                        </Button>
                    )}
                </div>
            </form>
        </div>
    );
}

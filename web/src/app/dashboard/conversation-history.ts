import type { ChatHistory, ChatMessage, ChatRun } from "@/lib/chat-client";
import type { Submission } from "./drafts";

export function submissionBody(submission: Submission) {
    const path = { expected_leaf_id: submission.leaf };
    if (submission.operation === "regenerate")
        return {
            ...path,
            operation: submission.operation,
            target_message_id: submission.target,
        };
    const content = [{ type: "text", text: submission.text }];
    return submission.operation === "edit"
        ? {
              ...path,
              content,
              operation: submission.operation,
              target_message_id: submission.target,
          }
        : { ...path, content };
}

export function acceptTurn(
    history: ChatHistory,
    submission: Submission,
    run: ChatRun
): ChatHistory {
    const reply: ChatMessage = {
        id: run.output_message_id,
        role: "assistant",
        content: [],
        run,
    };
    if (submission.operation === "send") {
        const pendingId = "pending-" + submission.key;
        const saved: ChatMessage = {
            id: run.input_message_id,
            role: "user",
            content: [{ type: "text", text: submission.text }],
            run: null,
        };
        // A replay has no optimistic row until the original submission is confirmed.
        const items = history.items.filter(
            (item) =>
                item.id !== pendingId &&
                item.id !== run.input_message_id &&
                item.id !== run.output_message_id
        );
        return {
            ...history,
            leaf_id: run.output_message_id,
            items: [...items, saved, reply],
        };
    }

    // A branch shares the visible prefix before its target. The server supplies fresh
    // version counts and pagination when the stream ends.
    const target = history.items.findIndex(
        (message) => message.id === submission.target
    );
    const prefix = target < 0 ? [] : history.items.slice(0, target);
    if (submission.operation === "edit") {
        prefix.push({
            id: run.input_message_id,
            role: "user",
            content: [{ type: "text", text: submission.text }],
            run: null,
        });
    }
    return {
        leaf_id: run.output_message_id,
        items: [...prefix, reply],
        next_cursor: null,
    };
}

export function mergeHistory(
    current: ChatHistory,
    latest: ChatHistory
): ChatHistory {
    // Matching the earliest fetched node establishes that its ancestors are unchanged.
    const first = latest.items[0];
    if (!first) return latest;
    const earlier = current.items.findIndex((item) => item.id === first.id);
    if (earlier <= 0) return latest;
    return {
        ...latest,
        items: [...current.items.slice(0, earlier), ...latest.items],
        next_cursor: current.next_cursor,
    };
}

"use client";
import { createContext, useContext, useState, type ReactNode } from "react";

export type Turn =
    | { operation: "send"; text: string }
    | { operation: "edit"; target: string; text: string }
    | { operation: "regenerate"; target: string };

export type Submission = Turn & { key: string; leaf: string | null };

// Never persist drafts or pending request keys outside this dashboard session.
type DraftStore = {
    text: Map<string | null, string>;
    pending: Map<string, Submission>;
};
const Drafts = createContext<DraftStore | null>(null);
export function DraftProvider({ children }: { children: ReactNode }) {
    const [drafts] = useState<DraftStore>(() => ({
        text: new Map(),
        pending: new Map(),
    }));
    return <Drafts.Provider value={drafts}>{children}</Drafts.Provider>;
}
export function useDiscardDraft() {
    const drafts = useContext(Drafts);
    return (id: string) => {
        drafts?.text.delete(id);
        drafts?.pending.delete(id);
    };
}

export function useDraft(id: string | null) {
    const drafts = useContext(Drafts);
    const [draft, update] = useState(() => drafts?.text.get(id) ?? "");
    const [retry, showRetry] = useState<Submission | null>(() =>
        id ? (drafts?.pending.get(id) ?? null) : null
    );
    function remember(target: string, submission: Submission) {
        drafts?.pending.set(target, submission);
    }
    function setRetry(value: Submission | null, target = id) {
        showRetry(value);
        if (!target) return;
        if (value) remember(target, value);
        else drafts?.pending.delete(target);
    }
    function setDraft(value: string, target = id) {
        update(value);
        if (value) drafts?.text.set(target, value);
        else drafts?.text.delete(target);
    }
    function promote(target: string) {
        drafts?.text.delete(null);
        if (draft) drafts?.text.set(target, draft);
    }
    return { draft, setDraft, promote, retry, setRetry, remember };
}

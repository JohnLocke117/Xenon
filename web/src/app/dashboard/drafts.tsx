"use client";
import { createContext, useContext, useState, type ReactNode } from "react";

// Drafts live only for this dashboard session, never in persistent browser storage.
const Drafts = createContext<Map<string | null, string> | null>(null);
export function DraftProvider({ children }: { children: ReactNode }) {
    const [drafts] = useState(() => new Map<string | null, string>());
    return <Drafts.Provider value={drafts}>{children}</Drafts.Provider>;
}
export function useDraft(id: string | null) {
    const drafts = useContext(Drafts);
    const [draft, update] = useState(() => drafts?.get(id) ?? "");
    function setDraft(value: string, target = id) {
        update(value);
        if (value) drafts?.set(target, value);
        else drafts?.delete(target);
    }
    function promote(target: string) {
        drafts?.delete(null);
        if (draft) drafts?.set(target, draft);
    }
    return { draft, setDraft, promote };
}

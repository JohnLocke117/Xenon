"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { llm, providerName, type ActiveConfiguration } from "@/lib/llm-client";

export function ActiveLLM() {
    const [active, setActive] = useState<ActiveConfiguration | null>(null);

    useEffect(() => {
        let current = true;
        const refresh = () => {
            void llm<ActiveConfiguration>("active")
                .then((result) => {
                    if (current) setActive(result);
                })
                .catch(() => undefined);
        };
        refresh();
        window.addEventListener("focus", refresh);
        return () => {
            current = false;
            window.removeEventListener("focus", refresh);
        };
    }, []);

    if (!active) return null;
    const selection = active.configuration;
    return (
        <p className="mb-3 text-sm text-muted-foreground">
            <Link
                className="underline-offset-4 hover:underline"
                href="/dashboard/settings#llm-configurations"
            >
                {selection
                    ? `${selection.name} · ${providerName[selection.provider]} · ${selection.model}`
                    : "Activate an LLM configuration"}
            </Link>
        </p>
    );
}

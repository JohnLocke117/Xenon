"use client";

import { Box } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Select, Alert } from "@johnlocke117/compass-ui";
import { settingsPaths } from "./settings/paths";
import {
    llm,
    type ActiveConfiguration,
    type LLMConfiguration,
} from "@/lib/llm-client";

export function useModelPicker({
    busy,
    switching,
    onSwitchingChange,
}: {
    busy: boolean;
    switching: boolean;
    onSwitchingChange: (switching: boolean) => void;
}) {
    const [active, setActive] = useState<ActiveConfiguration | null>(null);
    const [configs, setConfigs] = useState<LLMConfiguration[] | null>(null);
    const [loadError, setLoadError] = useState("");
    const [activationError, setActivationError] = useState("");
    const [refresh, setRefresh] = useState(0);
    const trigger = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (switching) return;
        const controller = new AbortController();
        const readActive = async () => {
            try {
                const selection = await llm<ActiveConfiguration>(
                    "active",
                    "GET",
                    undefined,
                    controller.signal
                );
                if (!controller.signal.aborted) {
                    setActive(selection);
                    setLoadError("");
                }
            } catch (error) {
                if (!controller.signal.aborted)
                    setLoadError(
                        error instanceof Error
                            ? error.message
                            : "Could not load the active model."
                    );
            }
        };
        void readActive();
        window.addEventListener("focus", readActive);
        const poll = window.setInterval(() => {
            if (
                active?.switching_blocked ||
                trigger.current?.getAttribute("aria-expanded") === "true"
            )
                void readActive();
        }, 3000);
        return () => {
            controller.abort();
            window.removeEventListener("focus", readActive);
            window.clearInterval(poll);
        };
    }, [active?.switching_blocked, busy, switching, refresh]);

    const [listError, setListError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        void llm<LLMConfiguration[]>(
            "configurations",
            "GET",
            undefined,
            controller.signal
        )
            .then((items) => {
                if (controller.signal.aborted) return;
                setConfigs(items);
                setListError("");
            })
            .catch((error: unknown) => {
                if (!controller.signal.aborted)
                    setListError(
                        error instanceof Error
                            ? error.message
                            : "Could not load saved models."
                    );
            });
        return () => controller.abort();
    }, [refresh]);

    const selected = active?.configuration;
    const blocked = busy || active?.switching_blocked;
    const error = activationError || loadError || listError;

    async function activate(configurationId: string) {
        if (blocked || switching || !active) return;
        onSwitchingChange(true);
        setActivationError("");
        try {
            const confirmed = await llm<ActiveConfiguration>("active", "PUT", {
                configuration_id: configurationId,
            });
            setActive(confirmed);
            trigger.current?.focus();
        } catch (error) {
            setActivationError(
                error instanceof Error
                    ? error.message
                    : "Could not switch models."
            );
        } finally {
            onSwitchingChange(false);
        }
    }

    const choices = configs ?? [];
    const options = (
        selected && !choices.some((c) => c.id === selected.id)
            ? [selected, ...choices]
            : choices
    ).map((c) => ({
        value: c.id,
        label: choices.some(
            (other) => other.id !== c.id && other.model === c.model
        )
            ? `${c.model} · ${c.name}`
            : c.model,
    }));
    const picker = (
        <>
            {error && (
                <Alert
                    className="w-full"
                    tone="error"
                    role="alert"
                    heading={error}
                    action={{
                        label: "Refresh models",
                        onClick: () => {
                            setActivationError("");
                            setRefresh((v) => v + 1);
                        },
                    }}
                />
            )}
            {blocked && !busy && (
                <span className="text-sm" role="status">
                    You can switch models when all active responses finish.
                </span>
            )}
            {!options.length && configs && !error ? (
                <Link className="text-sm underline" href={settingsPaths.models}>
                    Manage configurations
                </Link>
            ) : (
                <Select
                    ref={trigger}
                    label="Choose model"
                    hideLabel
                    appearance="quiet"
                    leadingIcon={<Box />}
                    side="top"
                    align="end"
                    panelWidth={224}
                    value={selected?.id ?? ""}
                    options={options}
                    placeholder={
                        switching
                            ? "Switching model…"
                            : !active
                              ? "Loading model…"
                              : "Choose model"
                    }
                    disabled={
                        !active || !!blocked || switching || !options.length
                    }
                    onPointerDown={() => setRefresh((v) => v + 1)}
                    onKeyDown={(e) => {
                        if (
                            ["Enter", " ", "ArrowDown", "ArrowUp"].includes(
                                e.key
                            )
                        )
                            setRefresh((v) => v + 1);
                    }}
                    onValueChange={(id) => {
                        if (id && id !== selected?.id) void activate(id);
                    }}
                />
            )}
        </>
    );
    return {
        picker,
        ready: !!selected && !loadError && !switching,
        setup:
            !active || selected || !configs || error
                ? null
                : options.length
                  ? "choose"
                  : "connect",
    };
}

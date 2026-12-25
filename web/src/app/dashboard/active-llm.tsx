"use client";

import { Check, ChevronDown, Layers3 } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { settingsPaths } from "./settings/paths";
import {
    llm,
    providerName,
    type ActiveConfiguration,
    type LLMConfiguration,
} from "@/lib/llm-client";

export function ModelPicker({
    busy,
    openBelow,
    switching,
    onSwitchingChange,
}: {
    busy: boolean;
    openBelow: boolean;
    switching: boolean;
    onSwitchingChange: (switching: boolean) => void;
}) {
    const [open, setOpen] = useState(false);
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
        const poll = open ? window.setInterval(readActive, 3000) : undefined;
        return () => {
            controller.abort();
            window.removeEventListener("focus", readActive);
            window.clearInterval(poll);
        };
    }, [open, busy, switching, refresh]);

    const [listError, setListError] = useState("");
    useEffect(() => {
        if (!open) return;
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
    }, [open, refresh]);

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
            setOpen(false);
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

    return (
        <div
            className="relative min-w-0"
            onKeyDown={(event) => {
                if (open && event.key === "Escape") {
                    event.stopPropagation();
                    setOpen(false);
                    trigger.current?.focus();
                }
            }}
        >
            <Button
                ref={trigger}
                type="button"
                variant="selection"
                size="sm"
                className="max-w-full border border-border"
                aria-label="Choose model"
                aria-expanded={open}
                aria-controls="composer-models"
                onClick={() => {
                    setActivationError("");
                    setOpen((current) => !current);
                }}
            >
                <Layers3 size={15} className="shrink-0" aria-hidden="true" />
                <span className="truncate">
                    {selected?.name ??
                        (loadError
                            ? "Model unavailable"
                            : active
                              ? "Choose model"
                              : "Loading model…")}
                </span>
                <ChevronDown
                    size={14}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden="true"
                />
            </Button>
            <div
                id="composer-models"
                hidden={!open}
                className={cn(
                    "absolute end-0 z-10 max-h-[min(24rem,32dvh)] w-80 max-w-[calc(100vw-5.5rem)] space-y-2 overflow-y-auto overscroll-contain rounded-surface border bg-card p-3 shadow-lg",
                    openBelow ? "top-full mt-1.5" : "bottom-full mb-1.5"
                )}
            >
                <p className="px-2 text-sm font-semibold">Model</p>
                <p className="px-2 text-xs text-muted-foreground">
                    Applies to future messages across your account.
                </p>
                {blocked && (
                    <p
                        role="status"
                        className="px-2 text-xs text-muted-foreground"
                    >
                        You can switch models when all active responses finish.
                    </p>
                )}
                {error && (
                    <div className="px-2">
                        <p role="alert" className="text-sm text-destructive">
                            {error}
                        </p>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                                setActivationError("");
                                setRefresh((value) => value + 1);
                            }}
                        >
                            Refresh models
                        </Button>
                    </div>
                )}
                {!configs && !error && (
                    <p
                        role="status"
                        className="px-2 text-sm text-muted-foreground"
                    >
                        Loading saved models…
                    </p>
                )}
                {configs?.length === 0 && (
                    <p className="px-2 text-sm text-muted-foreground">
                        No saved configurations. Add one in Settings to get
                        started.
                    </p>
                )}
                {!!configs?.length && (
                    <ul className="max-h-[min(30dvh,13rem)] overflow-y-auto">
                        {configs.map((config) => {
                            const current = config.id === selected?.id;
                            return (
                                <li key={config.id}>
                                    <Button
                                        type="button"
                                        variant="selection"
                                        className="h-auto min-h-11 w-full justify-start py-1.5 text-left aria-current:disabled:opacity-100"
                                        aria-current={
                                            current ? "true" : undefined
                                        }
                                        disabled={
                                            !!blocked ||
                                            switching ||
                                            !active ||
                                            current
                                        }
                                        onClick={() => void activate(config.id)}
                                    >
                                        <span className="grid min-w-0 flex-1">
                                            <span className="truncate">
                                                {config.name}
                                            </span>
                                            <span className="truncate text-xs font-normal text-muted-foreground">
                                                {providerName[config.provider]}{" "}
                                                · {config.model}
                                            </span>
                                        </span>
                                        {current && (
                                            <Check
                                                size={16}
                                                className="shrink-0"
                                                aria-hidden="true"
                                            />
                                        )}
                                    </Button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {switching && (
                    <p
                        role="status"
                        className="px-2 text-xs text-muted-foreground"
                    >
                        Switching model…
                    </p>
                )}
                <Button
                    asChild
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start border-t"
                >
                    <Link href={settingsPaths.models}>
                        Manage configurations
                    </Link>
                </Button>
            </div>
        </div>
    );
}

"use client";

import { Button, EmptyState, Card } from "@johnlocke117/compass-ui";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import {
    llm,
    providerName,
    type ActiveConfiguration,
    type Catalog,
    type LLMConfiguration,
    type Provider,
} from "@/lib/llm-client";
import {
    ConfigurationActionDialog,
    ConfigurationDeleteButton,
    type ConfigurationAction,
} from "./llm-configuration-action";
import { ConfigurationDialog } from "./llm-configuration-dialog";

const unavailable: Catalog = { models: [], freshness: "unavailable" };
const providerPath = "models/openrouter";
const cardMotion =
    "motion-safe:transition-transform motion-safe:duration-200 motion-safe:hover:scale-[1.02]";

export function LLMConfigurations() {
    const [configs, setConfigs] = useState<LLMConfiguration[] | null>(null);
    const [active, setActive] = useState<ActiveConfiguration | null>(null);
    const [providers, setProviders] = useState<Provider[]>([]);
    const [catalog, setCatalog] = useState<Catalog>(unavailable);
    const [editor, setEditor] = useState<{
        configuration: LLMConfiguration | null;
        opener: HTMLElement;
        keyNotice?: string;
    } | null>(null);
    const addCard = useRef<HTMLButtonElement>(null);
    const [action, setAction] = useState<ConfigurationAction | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    async function refresh() {
        const [configs, active] = await Promise.all([
            llm<LLMConfiguration[]>("configurations"),
            llm<ActiveConfiguration>("active"),
        ]);
        setConfigs(configs);
        setActive(active);
    }

    useEffect(() => {
        void Promise.all([
            llm<LLMConfiguration[]>("configurations"),
            llm<ActiveConfiguration>("active"),
            llm<Provider[]>("providers"),
        ])
            .then(([items, selection, types]) => {
                setConfigs(items);
                setActive(selection);
                setProviders(types);
            })
            .catch((error: Error) => setError(error.message));
        void llm<Catalog>(providerPath)
            .then(setCatalog)
            .catch(() => setCatalog(unavailable));
    }, []);

    const blocked = active?.switching_blocked === true;
    useEffect(() => {
        const poll = () => {
            if (document.visibilityState !== "hidden")
                void llm<ActiveConfiguration>("active")
                    .then(setActive)
                    .catch(() => undefined);
        };
        window.addEventListener("focus", poll);
        const timer = window.setInterval(poll, 3000);
        return () => {
            window.removeEventListener("focus", poll);
            window.clearInterval(timer);
        };
    }, []);

    function run(operation: () => Promise<string>) {
        setBusy(true);
        setError("");
        setNotice("");
        void operation()
            .then(async (message) => {
                setNotice(message);
                await refresh();
            })
            .catch((error: Error) => {
                setError(error.message);
                void llm<ActiveConfiguration>("active")
                    .then(setActive)
                    .catch(() => undefined);
            })
            .finally(() => setBusy(false));
    }

    async function finishSave(saved: LLMConfiguration) {
        setError("");
        setNotice("");
        try {
            await refresh();
        } catch {
            setConfigs((items) =>
                items?.some((item) => item.id === saved.id)
                    ? items.map((item) => (item.id === saved.id ? saved : item))
                    : [...(items ?? []), saved]
            );
            setError("Configuration saved, but the list could not refresh.");
            setEditor(null);
            return;
        }
        setNotice("Configuration saved.");
        setEditor(null);
    }

    async function finishAction(completed: ConfigurationAction) {
        const deleted = completed.kind === "delete";
        const message = deleted
            ? "Configuration deleted."
            : "API key replaced.";
        setError("");
        setNotice("");
        try {
            await refresh();
            setNotice(message);
        } catch {
            if (deleted) {
                setConfigs(
                    (items) =>
                        items?.filter(
                            (item) => item.id !== completed.configuration.id
                        ) ?? null
                );
            }
            setError(message + " The list could not refresh.");
        }
        setAction(null);
        if (deleted) {
            setEditor(null);
            requestAnimationFrame(() => addCard.current?.focus());
        } else {
            setEditor(
                (current) => current && { ...current, keyNotice: message }
            );
        }
    }

    function setSelection(configurationId: string | null) {
        run(async () => {
            await llm("active", "PUT", { configuration_id: configurationId });
            return configurationId
                ? "Configuration activated."
                : "Configuration deactivated.";
        });
    }

    return (
        <div id="llm-configurations" className="space-y-4">
            {error && (
                <p role="alert" className="text-sm text-destructive">
                    {error}
                </p>
            )}
            {notice && (
                <p role="status" className="text-sm">
                    {notice}
                </p>
            )}
            {blocked && (
                <p className="text-sm text-muted-foreground">
                    Wait for your chat response to finish before switching.
                </p>
            )}
            {configs === null && !error && (
                <p className="text-sm text-muted-foreground">
                    Loading configurations…
                </p>
            )}
            {configs?.length === 0 && (
                <EmptyState
                    layout="onboarding"
                    heading="No saved configurations."
                />
            )}
            <ul role="list" className="grid gap-6">
                <li className="min-w-0">
                    <Button
                        ref={addCard}
                        type="button"
                        appearance="secondary"
                        aria-haspopup="dialog"
                        className="ms-auto"
                        disabled={busy || !providers.length}
                        onClick={(event) =>
                            setEditor({
                                configuration: null,
                                opener: event.currentTarget,
                            })
                        }
                    >
                        <Plus aria-hidden="true" className="size-6" />
                        Add New Configuration
                    </Button>
                </li>
                {configs?.map((item) => {
                    const selected = active?.configuration?.id === item.id;
                    return (
                        <li key={item.id} className="min-w-0">
                            <h2 className="sr-only">{item.name}</h2>
                            <Card
                                heading={item.name}
                                status={
                                    selected
                                        ? { tone: "success", label: "Active" }
                                        : undefined
                                }
                                className={cn(
                                    "relative flex flex-col gap-4 pe-14",
                                    cardMotion
                                )}
                            >
                                <button
                                    type="button"
                                    aria-label={`Edit ${item.name}`}
                                    aria-haspopup="dialog"
                                    className="absolute inset-0 z-10 cursor-pointer rounded-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
                                    disabled={busy}
                                    onClick={(event) =>
                                        setEditor({
                                            configuration: item,
                                            opener: event.currentTarget,
                                        })
                                    }
                                />
                                <div className="space-y-2">
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="absolute top-4 end-4">
                                            {" "}
                                            <ConfigurationDeleteButton
                                                name={item.name}
                                                active={selected}
                                                disabled={busy}
                                                className="relative z-20"
                                                onClick={(event) =>
                                                    setAction({
                                                        kind: "delete",
                                                        configuration: item,
                                                        opener: event.currentTarget,
                                                    })
                                                }
                                            />
                                        </div>
                                    </div>
                                    <p className="text-sm text-muted-foreground">
                                        <span className="block font-medium">
                                            {providerName[item.provider]}
                                        </span>
                                        <span className="block wrap-anywhere">
                                            {item.model}
                                        </span>
                                    </p>
                                    {item.description && (
                                        <p className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">
                                            {item.description}
                                        </p>
                                    )}
                                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground empty:hidden">
                                        {item.parameters?.temperature !=
                                            null && (
                                            <span>
                                                Temperature{" "}
                                                {item.parameters.temperature}
                                            </span>
                                        )}
                                        {item.parameters?.max_output_tokens !=
                                            null && (
                                            <span>
                                                Max output{" "}
                                                {item.parameters.max_output_tokens.toLocaleString()}{" "}
                                                tokens
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <div className="mt-auto border-t pt-3">
                                    <Button
                                        type="button"
                                        size="sm"
                                        appearance="secondary"
                                        className="relative z-20 w-full disabled:pointer-events-auto"
                                        disabled={
                                            busy || blocked || active === null
                                        }
                                        onClick={() =>
                                            setSelection(
                                                selected ? null : item.id
                                            )
                                        }
                                    >
                                        {selected ? "Deactivate" : "Activate"}
                                    </Button>
                                </div>
                            </Card>
                        </li>
                    );
                })}
            </ul>
            {editor && (
                <ConfigurationDialog
                    existing={editor.configuration}
                    opener={editor.opener}
                    providers={providers}
                    catalog={catalog}
                    active={Boolean(
                        editor.configuration &&
                        active?.configuration?.id === editor.configuration.id
                    )}
                    keyNotice={editor.keyNotice}
                    onAction={setAction}
                    onSaved={finishSave}
                    onDismiss={() => setEditor(null)}
                />
            )}
            {action && (
                <ConfigurationActionDialog
                    action={action}
                    active={
                        active?.configuration?.id === action.configuration.id
                    }
                    onCompleted={() => finishAction(action)}
                    onDismiss={() => setAction(null)}
                />
            )}
        </div>
    );
}

"use client";

import { Button, EmptyState, Card } from "@johnlocke117/compass-ui";
import { Box } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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
        <div id="llm-configurations" className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-editorial text-4xl sm:text-[40px]">
                    Model configurations
                </h1>
                <p className="order-1 mt-3 w-full text-muted-foreground">
                    The active model applies to future messages across your
                    account.
                </p>
                {configs?.length === 0 && (
                    <EmptyState
                        className="order-2 mt-36 mb-5 w-full"
                        layout="onboarding"
                        icon={<Box />}
                        heading="Connect your first model"
                    >
                        Choose a model, then save and activate your
                        configuration.
                    </EmptyState>
                )}
                <Button
                    ref={addCard}

                    aria-haspopup="dialog"
                    className={
                        configs?.length === 0 ? "order-3 mx-auto" : undefined
                    }
                    disabled={busy || !providers.length}
                    onClick={(event) =>
                        setEditor({
                            configuration: null,
                            opener: event.currentTarget,
                        })
                    }
                >
                    Add configuration
                </Button>
            </div>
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
            <ul className="grid gap-6 pt-9">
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
                                className="model-card"
                            >
                                <div className="w-full space-y-1">
                                    <Box
                                        aria-hidden
                                        size={20}
                                        className="absolute start-7 top-6"
                                    />
                                    <div className="absolute top-4 end-4">
                                        <ConfigurationDeleteButton
                                            name={item.name}
                                            active={selected}
                                            disabled={busy}
                                            onClick={(event) =>
                                                setAction({
                                                    kind: "delete",
                                                    configuration: item,
                                                    opener: event.currentTarget,
                                                })
                                            }
                                        />
                                    </div>
                                    <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
                                        <span className="font-medium">
                                            {providerName[item.provider]}{" "}
                                            <span
                                                aria-hidden
                                                className="ms-3 me-1"
                                            >
                                                /
                                            </span>
                                        </span>
                                        <span className="block font-mono wrap-anywhere">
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
                                <div className="flex w-full flex-wrap gap-2">
                                    <Button
                                        appearance="secondary"
                                        aria-label={`Edit ${item.name}`}
                                        aria-haspopup="dialog"
                                        disabled={busy}
                                        onClick={(event) =>
                                            setEditor({
                                                configuration: item,
                                                opener: event.currentTarget,
                                            })
                                        }
                                    >
                                        Edit
                                    </Button>
                                    {item.has_credential && (
                                        <Button
                                            appearance="quiet"
                                            aria-label={`Replace API key for ${item.name}`}
                                            aria-haspopup="dialog"
                                            disabled={busy}
                                            onClick={(event) =>
                                                setAction({
                                                    kind: "replace",
                                                    configuration: item,
                                                    opener: event.currentTarget,
                                                })
                                            }
                                        >
                                            Replace API key
                                        </Button>
                                    )}
                                    <Button
                                        appearance="secondary"
                                        className="ms-auto"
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

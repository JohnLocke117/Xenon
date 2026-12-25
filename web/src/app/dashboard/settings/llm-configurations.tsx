"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
    llm,
    providerName,
    type ActiveConfiguration,
    type Catalog,
    type LLMConfiguration,
    type Model,
    type Provider,
} from "@/lib/llm-client";

const unavailable: Catalog = { models: [], freshness: "unavailable" };
const selectClass =
    "h-9 w-full rounded-control border bg-background px-3 text-sm";
const providerPath = "models/openrouter";

function ModelDetails({
    model,
    freshness,
}: {
    model?: Model;
    freshness: Catalog["freshness"];
}) {
    if (!model)
        return (
            <p className="text-sm text-muted-foreground">
                Model metadata unavailable.
            </p>
        );
    const capabilities = [
        model.reasoning && "Reasoning",
        model.tools && "Tools",
        model.structured_output && "Structured output",
        model.temperature && "Temperature",
        model.attachments && "Attachments",
    ].filter(Boolean);
    return (
        <div className="space-y-1 rounded-surface border p-3 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">
                {model.name}
                {freshness === "stale" && " · Stale metadata"}
            </p>
            <p>
                Context window{" "}
                {model.context_window?.toLocaleString() ?? "unknown"}
            </p>
            <p>
                Maximum output{" "}
                {model.max_output_tokens?.toLocaleString() ?? "unknown"}
            </p>
            <p>
                USD per million tokens · Input {model.input_price ?? "unknown"}{" "}
                · Output {model.output_price ?? "unknown"}
            </p>
            {capabilities.length > 0 && <p>{capabilities.join(" · ")}</p>}
        </div>
    );
}

function ConfigurationForm({
    existing,
    providers,
    catalog,
    busy,
    run,
    close,
}: {
    existing: LLMConfiguration | null;
    providers: Provider[];
    catalog: Catalog;
    busy: boolean;
    run: (operation: () => Promise<string>) => void;
    close: () => void;
}) {
    const [provider, setProvider] = useState<Provider>(
        existing?.provider ?? providers[0] ?? "openrouter"
    );
    const [modelId, setModelId] = useState(existing?.model ?? "");
    const [manual, setManual] = useState(
        Boolean(
            existing &&
            !catalog.models.some((model) => model.id === existing.model)
        )
    );
    const [search, setSearch] = useState("");
    const selected = catalog.models.find((model) => model.id === modelId);
    const matches = catalog.models.filter((model) =>
        (model.name + " " + model.id)
            .toLowerCase()
            .includes(search.trim().toLowerCase())
    );
    const manualEntry = manual || !catalog.models.length;
    const path = existing ? "configurations/" + existing.id : "configurations";

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const temperature = data.get("temperature");
        const limit = data.get("max_output_tokens");
        const fields = {
            name: String(data.get("name")),
            description: String(data.get("description")) || null,
            model: provider === "mock" ? "mock" : modelId.trim(),
            parameters: {
                temperature: temperature
                    ? Number(temperature)
                    : temperature === null && existing?.model === modelId
                      ? existing.parameters.temperature
                      : null,
                max_output_tokens: limit ? Number(limit) : null,
            },
        };
        const key = String(data.get("api_key") ?? "");
        run(async () => {
            if (existing)
                await llm(path, "PATCH", {
                    ...fields,
                    version: existing.version,
                });
            else
                await llm(path, "POST", {
                    ...fields,
                    provider,
                    ...(key ? { api_key: key } : {}),
                });
            close();
            return "Configuration saved.";
        });
    }

    function check(form: HTMLFormElement | null) {
        if (!form) return;
        const key = new FormData(form).get("api_key");
        if (!existing && provider === "openrouter" && !key) {
            form.reportValidity();
            return;
        }
        run(async () => {
            await llm("test-connection", "POST", {
                provider,
                ...(existing
                    ? { configuration_id: existing.id }
                    : key
                      ? { api_key: key }
                      : {}),
            });
            return provider === "mock"
                ? "Mock provider ready."
                : "OpenRouter key authenticated. Model access is checked when you send a chat.";
        });
    }

    return (
        <form
            className="grid gap-3 rounded-surface border p-4"
            onSubmit={submit}
        >
            <label className="grid gap-1 text-sm">
                Name
                <Input
                    name="name"
                    defaultValue={existing?.name}
                    required
                    maxLength={120}
                />
            </label>
            <label className="grid gap-1 text-sm">
                Description
                <Input
                    name="description"
                    defaultValue={existing?.description ?? ""}
                    maxLength={1000}
                />
            </label>
            <label className="grid gap-1 text-sm">
                Provider
                <select
                    className={selectClass}
                    value={provider}
                    disabled={Boolean(existing)}
                    onChange={(event) => {
                        setProvider(event.target.value as Provider);
                        setModelId("");
                    }}
                >
                    {providers.map((option) => (
                        <option key={option} value={option}>
                            {providerName[option]}
                        </option>
                    ))}
                </select>
            </label>
            {provider === "openrouter" && (
                <>
                    {!existing && (
                        <label className="grid gap-1 text-sm">
                            API key
                            <Input
                                name="api_key"
                                type="password"
                                autoComplete="off"
                                required
                                maxLength={512}
                            />
                        </label>
                    )}
                    {catalog.models.length > 0 && (
                        <label className="flex items-center gap-2 text-sm">
                            <input
                                type="checkbox"
                                checked={manual}
                                onChange={(event) =>
                                    setManual(event.target.checked)
                                }
                            />
                            Enter a model ID manually
                        </label>
                    )}
                    {manualEntry ? (
                        <label className="grid gap-1 text-sm">
                            Model ID
                            <Input
                                value={modelId}
                                onChange={(event) =>
                                    setModelId(event.target.value)
                                }
                                required
                                maxLength={255}
                            />
                        </label>
                    ) : (
                        <>
                            <label className="grid gap-1 text-sm">
                                Search models
                                <Input
                                    value={search}
                                    onChange={(event) =>
                                        setSearch(event.target.value)
                                    }
                                />
                            </label>
                            <label className="grid gap-1 text-sm">
                                Model
                                <select
                                    className={selectClass}
                                    value={modelId}
                                    onChange={(event) =>
                                        setModelId(event.target.value)
                                    }
                                    required
                                >
                                    <option value="">Select a model</option>
                                    {selected &&
                                        !matches.includes(selected) && (
                                            <option value={selected.id}>
                                                {selected.name}
                                            </option>
                                        )}
                                    {matches.map((model) => (
                                        <option key={model.id} value={model.id}>
                                            {model.name} ({model.id})
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </>
                    )}
                    <ModelDetails
                        model={selected}
                        freshness={catalog.freshness}
                    />
                    <div key={modelId} className="grid gap-3 sm:grid-cols-2">
                        {selected?.temperature === true && (
                            <label className="grid gap-1 text-sm">
                                Temperature
                                <Input
                                    name="temperature"
                                    type="number"
                                    min="0"
                                    max="2"
                                    step="any"
                                    defaultValue={
                                        existing?.model === modelId
                                            ? (existing.parameters
                                                  .temperature ?? "")
                                            : ""
                                    }
                                />
                            </label>
                        )}
                        <label className="grid gap-1 text-sm">
                            Maximum output tokens
                            <Input
                                name="max_output_tokens"
                                type="number"
                                min="1"
                                max={selected?.max_output_tokens ?? 2_000_000}
                                defaultValue={
                                    existing?.model === modelId
                                        ? (existing.parameters
                                              .max_output_tokens ?? "")
                                        : ""
                                }
                            />
                        </label>
                    </div>
                </>
            )}
            <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy}>
                    Save
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={(event) => check(event.currentTarget.form)}
                >
                    Test connection
                </Button>
                <Button type="button" variant="ghost" onClick={close}>
                    Cancel
                </Button>
            </div>
        </form>
    );
}

export function LLMConfigurations() {
    const [configs, setConfigs] = useState<LLMConfiguration[] | null>(null);
    const [active, setActive] = useState<ActiveConfiguration | null>(null);
    const [providers, setProviders] = useState<Provider[]>([]);
    const [catalog, setCatalog] = useState<Catalog>(unavailable);
    const [editor, setEditor] = useState<"new" | LLMConfiguration | null>(null);
    const [replacing, setReplacing] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);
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

    function setSelection(configurationId: string | null) {
        run(async () => {
            await llm("active", "PUT", { configuration_id: configurationId });
            return configurationId
                ? "Configuration activated."
                : "Active configuration cleared.";
        });
    }

    return (
        <Card id="llm-configurations">
            <CardHeader>
                <CardTitle>Saved configurations</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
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
                    <p className="text-sm text-muted-foreground">
                        No saved configurations.
                    </p>
                )}
                {configs?.map((item) => {
                    const selected = active?.configuration?.id === item.id;
                    return (
                        <div
                            key={item.id}
                            className="space-y-2 rounded-surface border p-3"
                        >
                            <p className="text-sm font-medium">
                                {item.name}
                                {selected && " · Active"}
                            </p>
                            <p className="text-sm break-all text-muted-foreground">
                                {providerName[item.provider]} · {item.model}
                            </p>
                            {item.description && (
                                <p className="text-sm text-muted-foreground">
                                    {item.description}
                                </p>
                            )}
                            <div className="flex flex-wrap gap-2">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={
                                        busy || blocked || active === null
                                    }
                                    onClick={() =>
                                        setSelection(selected ? null : item.id)
                                    }
                                >
                                    {selected ? "Clear" : "Activate"}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => setEditor(item)}
                                >
                                    Edit
                                </Button>
                                {item.has_credential && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={busy}
                                        onClick={() => setReplacing(item.id)}
                                    >
                                        Replace key
                                    </Button>
                                )}
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy || selected}
                                    onClick={() => setDeleting(item.id)}
                                >
                                    Delete
                                </Button>
                            </div>
                            {replacing === item.id && (
                                <form
                                    className="flex flex-wrap items-end gap-2"
                                    onSubmit={(event) => {
                                        event.preventDefault();
                                        const key = new FormData(
                                            event.currentTarget
                                        ).get("api_key");
                                        run(async () => {
                                            await llm(
                                                "configurations/" +
                                                    item.id +
                                                    "/credential",
                                                "PUT",
                                                { api_key: key }
                                            );
                                            setReplacing(null);
                                            return "API key replaced.";
                                        });
                                    }}
                                >
                                    <label className="grid gap-1 text-sm">
                                        New API key
                                        <Input
                                            name="api_key"
                                            type="password"
                                            autoComplete="off"
                                            maxLength={512}
                                            required
                                        />
                                    </label>
                                    <Button
                                        size="sm"
                                        type="submit"
                                        disabled={busy}
                                    >
                                        Save key
                                    </Button>
                                    <Button
                                        size="sm"
                                        type="button"
                                        variant="ghost"
                                        onClick={() => setReplacing(null)}
                                    >
                                        Cancel
                                    </Button>
                                </form>
                            )}
                            {deleting === item.id && (
                                <div className="flex flex-wrap items-center gap-2">
                                    <p className="text-sm">
                                        Delete {item.name}?
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="destructive"
                                        disabled={busy || selected}
                                        onClick={() =>
                                            run(async () => {
                                                await llm(
                                                    "configurations/" + item.id,
                                                    "DELETE"
                                                );
                                                setDeleting(null);
                                                return "Configuration deleted.";
                                            })
                                        }
                                    >
                                        Delete configuration
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => setDeleting(null)}
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            )}
                        </div>
                    );
                })}
                {editor ? (
                    <ConfigurationForm
                        key={editor === "new" ? "new" : editor.id}
                        existing={editor === "new" ? null : editor}
                        providers={providers}
                        catalog={catalog}
                        busy={busy}
                        run={run}
                        close={() => setEditor(null)}
                    />
                ) : (
                    <Button
                        type="button"
                        disabled={busy || !providers.length}
                        onClick={() => setEditor("new")}
                    >
                        New configuration
                    </Button>
                )}
            </CardContent>
        </Card>
    );
}

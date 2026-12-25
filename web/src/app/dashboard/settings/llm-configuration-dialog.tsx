"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import {
    llm,
    providerName,
    type Catalog,
    type LLMConfiguration,
    type Model,
    type Provider,
} from "@/lib/llm-client";

import {
    ConfigurationDeleteButton,
    type ConfigurationAction,
} from "./llm-configuration-action";

const selectClass =
    "h-10 w-full min-w-0 rounded-control border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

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

export function ConfigurationDialog({
    existing,
    providers,
    catalog,
    opener,
    active,
    keyNotice,
    onAction,
    onSaved,
    onDismiss,
}: {
    existing: LLMConfiguration | null;
    providers: Provider[];
    catalog: Catalog;
    opener: HTMLElement;
    active: boolean;
    keyNotice?: string;
    onAction: (action: ConfigurationAction) => void;
    onSaved: (configuration: LLMConfiguration) => Promise<void>;
    onDismiss: () => void;
}) {
    const nameInput = useRef<HTMLInputElement>(null);
    const [pending, setPending] = useState<"save" | "test" | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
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

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending) return;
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
        setPending("save");
        setError("");
        setNotice("");
        try {
            const saved = existing
                ? await llm<LLMConfiguration>(path, "PATCH", {
                      ...fields,
                      version: existing.version,
                  })
                : await llm<LLMConfiguration>(path, "POST", {
                      ...fields,
                      provider,
                      ...(key ? { api_key: key } : {}),
                  });
            await onSaved(saved);
        } catch (error) {
            setError((error as Error).message);
            setPending(null);
        }
    }

    async function check(form: HTMLFormElement | null) {
        if (!form || pending) return;
        const key = new FormData(form).get("api_key");
        if (!existing && provider === "openrouter" && !key) {
            const input = form.elements.namedItem("api_key");
            if (input instanceof HTMLInputElement) input.reportValidity();
            return;
        }
        setPending("test");
        setError("");
        setNotice("");
        try {
            await llm("test-connection", "POST", {
                provider,
                ...(existing
                    ? { configuration_id: existing.id }
                    : key
                      ? { api_key: key }
                      : {}),
            });
            setNotice(
                provider === "mock"
                    ? "Mock provider ready."
                    : "OpenRouter key authenticated. Model access is checked when you send a chat."
            );
        } catch (error) {
            setError((error as Error).message);
        } finally {
            setPending(null);
        }
    }

    return (
        <Modal
            title={existing ? "Edit configuration" : "Create configuration"}
            opener={opener}
            initialFocus={nameInput}
            busy={pending !== null}
            headerAction={
                existing && (
                    <ConfigurationDeleteButton
                        name={existing.name}
                        active={active}
                        disabled={pending !== null}
                        onClick={(event) =>
                            onAction({
                                kind: "delete",
                                configuration: existing,
                                opener: event.currentTarget,
                            })
                        }
                    />
                )
            }
            onDismiss={onDismiss}
        >
            <form className="flex min-h-0 flex-col" onSubmit={submit}>
                <div className="min-h-0 overflow-y-auto overscroll-contain">
                    <fieldset
                        disabled={pending !== null}
                        className="grid min-w-0 gap-4 px-4 py-5 sm:px-6"
                    >
                        <div className="grid gap-4 sm:grid-cols-2">
                            <label className="grid gap-1 text-sm">
                                Name
                                <Input
                                    name="name"
                                    ref={nameInput}
                                    defaultValue={existing?.name}
                                    required
                                    maxLength={120}
                                />
                            </label>
                            <label className="grid gap-1 text-sm">
                                Provider
                                <select
                                    className={selectClass}
                                    value={provider}
                                    disabled={Boolean(existing)}
                                    onChange={(event) => {
                                        setProvider(
                                            event.target.value as Provider
                                        );
                                        setModelId("");
                                        setError("");
                                        setNotice("");
                                    }}
                                >
                                    {(existing
                                        ? [existing.provider]
                                        : providers
                                    ).map((option) => (
                                        <option key={option} value={option}>
                                            {providerName[option]}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <label className="grid gap-1 text-sm">
                            Description
                            <Input
                                name="description"
                                defaultValue={existing?.description ?? ""}
                                maxLength={1000}
                            />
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
                                            onChange={() => {
                                                setError("");
                                                setNotice("");
                                            }}
                                        />
                                    </label>
                                )}
                                {existing?.has_credential && (
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-sm">API key</span>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            aria-haspopup="dialog"
                                            onClick={(event) =>
                                                onAction({
                                                    kind: "replace",
                                                    configuration: existing,
                                                    opener: event.currentTarget,
                                                })
                                            }
                                        >
                                            Replace key
                                        </Button>
                                        {keyNotice && (
                                            <p
                                                role="status"
                                                className="basis-full text-sm text-success"
                                            >
                                                {keyNotice}
                                            </p>
                                        )}
                                    </div>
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
                                                    setSearch(
                                                        event.target.value
                                                    )
                                                }
                                            />
                                        </label>
                                        <label className="grid gap-1 text-sm">
                                            Model
                                            <select
                                                className={selectClass}
                                                value={modelId}
                                                onChange={(event) =>
                                                    setModelId(
                                                        event.target.value
                                                    )
                                                }
                                                required
                                            >
                                                <option value="">
                                                    Select a model
                                                </option>
                                                {selected &&
                                                    !matches.includes(
                                                        selected
                                                    ) && (
                                                        <option
                                                            value={selected.id}
                                                        >
                                                            {selected.name}
                                                        </option>
                                                    )}
                                                {matches.map((model) => (
                                                    <option
                                                        key={model.id}
                                                        value={model.id}
                                                    >
                                                        {model.name} ({model.id}
                                                        )
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    </>
                                )}
                                {(modelId ||
                                    catalog.freshness === "unavailable") && (
                                    <ModelDetails
                                        model={selected}
                                        freshness={catalog.freshness}
                                    />
                                )}
                                <div
                                    key={modelId}
                                    className="grid gap-3 sm:grid-cols-2"
                                >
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
                                                              .temperature ??
                                                          "")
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
                                            max={
                                                selected?.max_output_tokens ??
                                                2_000_000
                                            }
                                            defaultValue={
                                                existing?.model === modelId
                                                    ? (existing.parameters
                                                          .max_output_tokens ??
                                                      "")
                                                    : ""
                                            }
                                        />
                                    </label>
                                </div>
                            </>
                        )}
                    </fieldset>
                </div>
                {(error || notice || pending) && (
                    <div className="shrink-0 border-t px-4 py-3 text-sm sm:px-6">
                        {error && (
                            <p role="alert" className="text-destructive">
                                {error}
                            </p>
                        )}
                        {notice && <p role="status">{notice}</p>}
                        {pending && (
                            <p role="status" className="text-muted-foreground">
                                {pending === "test"
                                    ? "Testing connection…"
                                    : "Saving configuration…"}
                            </p>
                        )}
                    </div>
                )}
                <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-4 sm:px-6">
                    <Button
                        type="button"
                        variant="outline"
                        disabled={pending !== null}
                        onClick={(event) =>
                            void check(event.currentTarget.form)
                        }
                    >
                        Test connection
                    </Button>
                    <div className="ml-auto flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            disabled={pending !== null}
                            onClick={onDismiss}
                        >
                            Cancel
                        </Button>
                        <Button type="submit" disabled={pending !== null}>
                            {existing ? "Save changes" : "Create"}
                        </Button>
                    </div>
                </footer>
            </form>
        </Modal>
    );
}

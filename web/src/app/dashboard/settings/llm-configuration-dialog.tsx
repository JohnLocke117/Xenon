"use client";

import {
    Button,
    TextField,
    NumberInput,
    PasswordInput,
    Select,
    Status,
    Combobox,
    Checkbox,
} from "@johnlocke117/compass-ui";
import { useRef, useState, type FormEvent } from "react";

import { Modal } from "./configuration-modal";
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
        <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-control bg-muted p-4 text-sm text-muted-foreground">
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
    const selected = catalog.models.find((model) => model.id === modelId);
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

    const testConnection = (
        <Button
            type="button"
            appearance="secondary"
            disabled={pending !== null}
            onClick={(event) => void check(event.currentTarget.form)}
        >
            Test connection
        </Button>
    );
    return (
        <Modal
            className="model-editor"
            title={existing ? "Edit configuration" : "New configuration"}
            opener={opener}
            initialFocus={nameInput}
            busy={pending !== null}
            onDismiss={onDismiss}
        >
            <form className="flex flex-1 flex-col" onSubmit={submit}>
                <div className="min-h-0 overflow-y-auto overscroll-contain">
                    <fieldset
                        disabled={pending !== null}
                        className="grid min-w-0 gap-7 py-1"
                    >
                        <div className="grid gap-4 sm:grid-cols-2">
                            <TextField
                                label="Configuration name"
                                name="name"
                                ref={nameInput}
                                defaultValue={existing?.name}
                                required
                                maxLength={120}
                            />
                            <Select
                                label="Provider"
                                value={provider}
                                disabled={!!existing}
                                options={(existing
                                    ? [existing.provider]
                                    : providers
                                ).map((value) => ({
                                    value,
                                    label: providerName[value],
                                }))}
                                onValueChange={(value) => {
                                    if (!value) return;
                                    setProvider(value as Provider);
                                    setModelId("");
                                    setError("");
                                    setNotice("");
                                }}
                            />
                        </div>
                        <TextField
                            label="Description"
                            name="description"
                            defaultValue={existing?.description ?? ""}
                            maxLength={1000}
                        />
                        {provider === "openrouter" && (
                            <>
                                {!existing && (
                                    <div className="grid items-end gap-4 sm:grid-cols-2">
                                        <PasswordInput
                                            label="API key"
                                            name="api_key"
                                            autoComplete="off"
                                            required
                                            maxLength={512}
                                            onChange={() => {
                                                setError("");
                                                setNotice("");
                                            }}
                                        />
                                        <div className="flex flex-wrap items-center gap-4">
                                            {testConnection}
                                            {notice && (
                                                <Status tone="success">
                                                    Verified
                                                </Status>
                                            )}
                                        </div>
                                    </div>
                                )}
                                {existing?.has_credential && (
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-sm">
                                            API key
                                            <span className="block mt-3 text-muted-foreground">
                                                Saved credential
                                            </span>
                                        </span>
                                        <Button
                                            type="button"
                                            size="sm"
                                            appearance="secondary"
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
                                <div className="grid gap-5 items-center border-t pt-6 sm:grid-cols-2">
                                    {manualEntry ? (
                                        <TextField
                                            label="Model ID"
                                            value={modelId}
                                            onChange={(event) =>
                                                setModelId(event.target.value)
                                            }
                                            required
                                            maxLength={255}
                                        />
                                    ) : (
                                        <Combobox
                                            label="Model"
                                            placeholder="Search models"
                                            value={modelId}
                                            options={catalog.models.map(
                                                (m) => ({
                                                    value: m.id,
                                                    label:
                                                        m.name +
                                                        " (" +
                                                        m.id +
                                                        ")",
                                                })
                                            )}
                                            onValueChange={setModelId}
                                            required
                                        />
                                    )}
                                    {catalog.models.length > 0 && (
                                        <label className="flex items-center gap-2 text-sm">
                                            <Checkbox
                                                checked={manual}
                                                onChange={(event) =>
                                                    setManual(
                                                        event.target.checked
                                                    )
                                                }
                                            />
                                            Enter a model ID manually
                                        </label>
                                    )}
                                </div>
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
                                        <NumberInput
                                            label="Temperature"
                                            name="temperature"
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
                                    )}
                                    <NumberInput
                                        label="Maximum output tokens"
                                        name="max_output_tokens"
                                        min="1"
                                        max={
                                            selected?.max_output_tokens ??
                                            2_000_000
                                        }
                                        defaultValue={
                                            existing?.model === modelId
                                                ? (existing.parameters
                                                      .max_output_tokens ?? "")
                                                : ""
                                        }
                                    />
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
                <footer className="mt-auto flex flex-wrap items-center gap-2 border-t pt-5">
                    {existing && (
                        <div className="flex items-center gap-3 text-xs text-muted-foreground">
                            {active &&
                                "Deactivate this configuration before deleting it."}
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
                        </div>
                    )}
                    {(existing || provider !== "openrouter") && testConnection}
                    <div className="ml-auto flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            appearance="secondary"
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

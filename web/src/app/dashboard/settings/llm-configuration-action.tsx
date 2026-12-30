"use client";

import { Button, IconButton, PasswordInput } from "@johnlocke117/compass-ui";
import { Box, Trash2 } from "lucide-react";
import {
    useRef,
    useState,
    type FormEvent,
    type MouseEventHandler,
} from "react";

import { Modal } from "./configuration-modal";
import { llm, type LLMConfiguration } from "@/lib/llm-client";
import { cn } from "@/lib/utils";

export type ConfigurationAction = {
    kind: "delete" | "replace";
    configuration: LLMConfiguration;
    opener: HTMLElement;
};

export function ConfigurationDeleteButton({
    name,
    active,
    disabled,
    className,
    onClick,
}: {
    name: string;
    active: boolean;
    disabled: boolean;
    className?: string;
    onClick: MouseEventHandler<HTMLButtonElement>;
}) {
    const label = `Delete ${name}`;
    return (
        <IconButton
            icon={<Trash2 />}
            type="button"
            appearance="quiet"
            aria-label={label}
            aria-haspopup="dialog"
            title={
                active
                    ? "Deactivate this configuration before deleting it"
                    : label
            }
            disabled={disabled || active}
            className={cn(
                "text-muted-foreground hover:text-destructive disabled:pointer-events-auto",
                className
            )}
            onClick={onClick}
        />
    );
}

export function ConfigurationActionDialog({
    action,
    active,
    onCompleted,
    onDismiss,
}: {
    action: ConfigurationAction;
    active: boolean;
    onCompleted: () => Promise<void>;
    onDismiss: () => void;
}) {
    const initialFocus = useRef<HTMLElement>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const { configuration, kind, opener } = action;
    const deleting = kind === "delete";

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy || (deleting && active)) return;
        const path = "configurations/" + configuration.id;
        const key = new FormData(event.currentTarget).get("api_key");
        setBusy(true);
        setError("");
        try {
            if (deleting) {
                await llm(path, "DELETE");
            } else {
                await llm(path + "/credential", "PUT", { api_key: key });
            }
            await onCompleted();
        } catch (error) {
            setError((error as Error).message);
            setBusy(false);
        }
    }

    return (
        <Modal
            title={deleting ? "Delete configuration?" : "Replace API key"}
            opener={opener}
            initialFocus={initialFocus}
            busy={busy}
            onDismiss={onDismiss}
        >
            <form
                onSubmit={submit}
                className="flex flex-1 flex-col justify-between gap-5"
            >
                <div className="space-y-8">
                    {deleting ? (
                        <>
                            <p className="wrap-anywhere">
                                {active
                                    ? "Deactivate this configuration before deleting it."
                                    : `Permanently delete “${configuration.name}”?`}
                            </p>
                            <p className="font-mono text-sm wrap-anywhere text-muted-foreground">
                                <strong className="mb-2 flex gap-3 font-sans text-foreground">
                                    <Box aria-hidden size={18} />
                                    {configuration.name}
                                </strong>
                                {configuration.model}
                            </p>
                        </>
                    ) : (
                        <>
                            <p className="wrap-anywhere">
                                Replace the API key saved for “
                                {configuration.name}”.
                            </p>
                            <PasswordInput
                                label="New API key"
                                ref={(element) => {
                                    initialFocus.current = element;
                                }}
                                name="api_key"
                                autoComplete="off"
                                maxLength={512}
                                required
                                disabled={busy}
                            />
                        </>
                    )}
                    {error && (
                        <p role="alert" className="text-destructive">
                            {error}
                        </p>
                    )}
                    {busy && (
                        <p role="status">
                            {deleting
                                ? "Deleting configuration…"
                                : "Saving API key…"}
                        </p>
                    )}
                </div>
                <footer className="flex flex-wrap justify-end gap-2 border-t pt-5">
                    <Button
                        ref={
                            deleting
                                ? (element) => {
                                      initialFocus.current = element;
                                  }
                                : undefined
                        }
                        type="button"
                        appearance="secondary"
                        disabled={busy}
                        onClick={onDismiss}
                    >
                        Cancel
                    </Button>
                    <Button
                        type="submit"
                        intent={deleting ? "destructive" : "default"}
                        disabled={busy || (deleting && active)}
                    >
                        {deleting ? "Delete configuration" : "Replace key"}
                    </Button>
                </footer>
            </form>
        </Modal>
    );
}

"use client";

import { Trash2 } from "lucide-react";
import {
    useRef,
    useState,
    type FormEvent,
    type MouseEventHandler,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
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
        <Button
            type="button"
            variant="ghost"
            size="icon"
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
        >
            <Trash2 aria-hidden="true" className="size-4" />
        </Button>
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
            className="max-w-sm"
            onDismiss={onDismiss}
        >
            <form onSubmit={submit} className="overflow-y-auto">
                <div className="space-y-3 px-4 py-4 text-sm sm:px-6">
                    {deleting ? (
                        <p className="wrap-anywhere">
                            {active
                                ? "Deactivate this configuration before deleting it."
                                : `Permanently delete “${configuration.name}”?`}
                        </p>
                    ) : (
                        <label className="grid gap-1">
                            New API key
                            <Input
                                ref={(element) => {
                                    initialFocus.current = element;
                                }}
                                name="api_key"
                                type="password"
                                autoComplete="off"
                                maxLength={512}
                                required
                                disabled={busy}
                            />
                        </label>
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
                <footer className="flex flex-wrap justify-end gap-2 border-t px-4 py-4 sm:px-6">
                    <Button
                        ref={
                            deleting
                                ? (element) => {
                                      initialFocus.current = element;
                                  }
                                : undefined
                        }
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        onClick={onDismiss}
                    >
                        Cancel
                    </Button>
                    <Button
                        type="submit"
                        variant={deleting ? "destructive" : "default"}
                        disabled={busy || (deleting && active)}
                    >
                        {deleting ? "Delete configuration" : "Save key"}
                    </Button>
                </footer>
            </form>
        </Modal>
    );
}

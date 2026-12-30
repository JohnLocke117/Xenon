"use client";

import { Check, Copy, Pencil, RotateCcw, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton, Tooltip } from "@johnlocke117/compass-ui";
import type { ChatMessage } from "@/lib/chat-client";

function ActionIcon({
    id,
    icon: Icon,
    label,
    tooltip = label,
    disabled,
    onClick,
}: {
    id?: string;
    icon: LucideIcon;
    label: string;
    tooltip?: string;
    disabled?: boolean;
    onClick: () => void;
}) {
    return (
        <Tooltip label={tooltip}>
            <IconButton
                id={id}
                appearance="quiet"
                aria-label={label}
                disabled={disabled}
                onClick={onClick}
                icon={<Icon />}
            />
        </Tooltip>
    );
}

export function MessageActions({
    message,
    readOnly,
    modelHint,
    busy,
    onEdit,
    onRegenerate,
}: {
    message: ChatMessage;
    readOnly: boolean;
    modelHint?: string;
    busy: boolean;
    onEdit: (text: string) => void;
    onRegenerate: () => void;
}) {
    const [copyStatus, setCopyStatus] = useState("");
    const text = message.content.map((part) => part.text).join("\n");
    const authored = message.role === "user";

    useEffect(() => {
        if (!copyStatus) return;
        const timer = window.setTimeout(() => setCopyStatus(""), 1800);
        return () => window.clearTimeout(timer);
    }, [copyStatus]);

    if (readOnly && !text) return null;

    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            setCopyStatus("Copied");
        } catch {
            setCopyStatus("Couldn’t copy");
        }
    }

    return (
        <span className="inline-flex shrink-0 items-center gap-0.5">
            <ActionIcon
                icon={copyStatus === "Copied" ? Check : Copy}
                label="Copy message"
                tooltip={copyStatus || "Copy"}
                disabled={!text}
                onClick={() => void copy()}
            />
            {!readOnly &&
                (authored ? (
                    <ActionIcon
                        id={"edit-" + message.id}
                        icon={Pencil}
                        label="Edit message"
                        tooltip={modelHint ?? "Edit"}
                        disabled={busy || message.id.startsWith("pending-")}
                        onClick={() => onEdit(text)}
                    />
                ) : (
                    <ActionIcon
                        id={"regenerate-" + message.id}
                        tooltip={modelHint}
                        icon={RotateCcw}
                        label="Regenerate"
                        disabled={busy}
                        onClick={onRegenerate}
                    />
                ))}
            <span role="status" className="sr-only">
                {copyStatus}
            </span>
        </span>
    );
}

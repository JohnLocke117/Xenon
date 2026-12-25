"use client";

import { Check, Copy, Pencil, RotateCcw, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ChatMessage } from "@/lib/chat-client";
import { cn } from "@/lib/utils";

function ActionIcon({
    icon: Icon,
    label,
    tooltip = label,
    muted,
    disabled,
    onClick,
}: {
    icon: LucideIcon;
    label: string;
    tooltip?: string;
    muted: boolean;
    disabled?: boolean;
    onClick: () => void;
}) {
    return (
        <span className="group/action relative inline-flex">
            <Button
                type="button"
                size="icon"
                variant="ghost"
                className={cn(
                    "size-7",
                    muted &&
                        "hover:bg-primary-foreground/15 focus-visible:outline-primary-foreground"
                )}
                aria-label={label}
                disabled={disabled}
                onClick={onClick}
            >
                <Icon size={14} aria-hidden="true" />
            </Button>
            <span
                aria-hidden="true"
                className="pointer-events-none invisible absolute end-0 bottom-full z-10 mb-1 w-max rounded-control border bg-card px-2 py-1 text-xs font-medium text-foreground opacity-0 shadow-sm group-hover/action:visible group-hover/action:opacity-100 group-focus-within/action:visible group-focus-within/action:opacity-100 motion-safe:transition-opacity"
            >
                {tooltip}
            </span>
        </span>
    );
}

export function MessageActions({
    message,
    readOnly,
    busy,
    onEdit,
    onRegenerate,
}: {
    message: ChatMessage;
    readOnly: boolean;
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

    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            setCopyStatus("Copied");
        } catch {
            setCopyStatus("Couldn’t copy");
        }
    }

    return (
        <span className="ms-auto inline-flex shrink-0 items-center gap-0.5 group-hover/message:opacity-100 group-focus-within/message:opacity-100 pointer-fine:opacity-0 motion-safe:transition-opacity">
            <ActionIcon
                icon={copyStatus === "Copied" ? Check : Copy}
                label="Copy message"
                tooltip={copyStatus || "Copy"}
                muted={authored}
                disabled={!text}
                onClick={() => void copy()}
            />
            {!readOnly &&
                (authored ? (
                    <ActionIcon
                        icon={Pencil}
                        label="Edit message"
                        tooltip="Edit"
                        muted
                        disabled={busy || message.id.startsWith("pending-")}
                        onClick={() => onEdit(text)}
                    />
                ) : (
                    <ActionIcon
                        icon={RotateCcw}
                        label="Regenerate"
                        muted={false}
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

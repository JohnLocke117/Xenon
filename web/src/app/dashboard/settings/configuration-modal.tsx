"use client";

import { useEffect, type ReactNode, type RefObject } from "react";
import { Dialog, IconButton } from "@johnlocke117/compass-ui";
import { X } from "lucide-react";

export function Modal({
    title,
    opener,
    initialFocus,
    busy = false,
    className,
    onDismiss,
    children,
}: {
    title: string;
    opener: HTMLElement;
    initialFocus?: RefObject<HTMLElement | null>;
    busy?: boolean;
    className?: string;
    onDismiss: () => void;
    children: ReactNode;
}) {
    useEffect(
        () => () => {
            queueMicrotask(() => {
                if (opener.isConnected && !opener.closest("[inert]"))
                    opener.focus();
            });
        },
        [opener]
    );
    return (
        <Dialog.Root
            open
            onOpenChange={(open) => {
                if (!open && !busy) onDismiss();
            }}
        >
            <Dialog.Content
                confirmation
                heading={title}
                initialFocusRef={initialFocus}
                className={["x-dialog", className].filter(Boolean).join(" ")}
            >
                <div className="absolute top-7 end-7">
                    <Dialog.Close>
                        <IconButton
                            aria-label="Close configuration dialog"
                            disabled={busy}
                            appearance="quiet"
                            icon={<X />}
                        />
                    </Dialog.Close>
                </div>
                {children}
            </Dialog.Content>
        </Dialog.Root>
    );
}

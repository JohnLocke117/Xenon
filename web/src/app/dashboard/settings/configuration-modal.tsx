"use client";

import { useEffect, type ReactNode, type RefObject } from "react";
import { Dialog } from "@johnlocke117/compass-ui";
export function Modal({
    title,
    opener,
    initialFocus,
    busy = false,
    className,
    headerAction,
    onDismiss,
    children,
}: {
    title: string;
    opener: HTMLElement;
    initialFocus?: RefObject<HTMLElement | null>;
    busy?: boolean;
    className?: string;
    headerAction?: ReactNode;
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
                {headerAction}
                {children}
            </Dialog.Content>
        </Dialog.Root>
    );
}

"use client";

import {
    useId,
    useLayoutEffect,
    useRef,
    type ReactNode,
    type RefObject,
} from "react";
import { cn } from "@/lib/utils";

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
    const titleId = useId();
    const dialog = useRef<HTMLDialogElement>(null);

    useLayoutEffect(() => {
        const element = dialog.current;
        if (!element) return;
        element.showModal();
        initialFocus?.current?.focus();
        return () => {
            element.close();
            if (opener.isConnected) opener.focus();
        };
    }, [initialFocus, opener]);

    return (
        <dialog
            ref={dialog}
            aria-labelledby={titleId}
            className={cn(
                "fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-hidden open:flex open:flex-col rounded-panel border border-border bg-card text-card-foreground shadow-xl backdrop:bg-primary/35",
                className
            )}
            onCancel={(event) => {
                event.preventDefault();
                if (!busy) onDismiss();
            }}
        >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-4 sm:px-6 sm:py-5">
                <h2 id={titleId} className="min-w-0 text-lg font-semibold">
                    {title}
                </h2>
                {headerAction}
            </header>
            {children}
        </dialog>
    );
}

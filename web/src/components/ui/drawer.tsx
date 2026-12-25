"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Drawer({
    id,
    label,
    open,
    onClose,
    children,
    className,
}: {
    id: string;
    label: string;
    open: boolean;
    onClose: () => void;
    children: ReactNode;
    className?: string;
}) {
    const dialog = useRef<HTMLDialogElement>(null);

    useEffect(() => {
        const element = dialog.current;
        if (!element) return;
        if (open && !element.open) element.showModal();
        if (!open && element.open) element.close();
    }, [open]);

    return (
        <dialog
            id={id}
            ref={dialog}
            aria-label={label}
            className={cn(
                "fixed inset-y-0 start-0 m-0 h-dvh max-h-none w-full max-w-[min(21rem,calc(100vw-2rem))] overflow-hidden rounded-e-panel border-e bg-background text-foreground backdrop:bg-primary/35",
                className
            )}
            onCancel={(event) => {
                event.preventDefault();
                onClose();
            }}
            onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            {children}
        </dialog>
    );
}

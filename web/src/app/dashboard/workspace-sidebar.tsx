"use client";

import Link from "next/link";
import { ArrowLeft, PanelLeft } from "lucide-react";
import { useSyncExternalStore, type ReactNode, type Ref } from "react";

import { Drawer, IconButton } from "@johnlocke117/compass-ui";
import { XenonIcon } from "@/components/xenon-icon";
import { cn } from "@/lib/utils";
import { SidebarAccount } from "./sidebar-account";

export const workspaceClassName =
    "isolate flex h-dvh min-w-0 bg-background text-foreground";
export const workspacePanelClassName =
    "relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background";
export const workspaceActionClassName =
    "relative flex h-10 w-full items-center overflow-hidden rounded-control text-sm font-medium hover:bg-accent disabled:opacity-50";

export function workspaceLabelClassName(expanded: boolean) {
    return cn(
        "min-w-0 truncate pe-2 motion-safe:transition-opacity",
        expanded ? "opacity-100 motion-safe:delay-75" : "opacity-0"
    );
}

const desktopQuery = "(min-width: 48rem)";
function subscribeToLayout(change: () => void) {
    const media = window.matchMedia?.(desktopQuery);
    media?.addEventListener("change", change);
    return () => media?.removeEventListener("change", change);
}
function isDesktopLayout() {
    return window.matchMedia?.(desktopQuery).matches ?? true;
}
const initialDesktopLayout = () => true;

export function useDesktopWorkspace() {
    return useSyncExternalStore(
        subscribeToLayout,
        isDesktopLayout,
        initialDesktopLayout
    );
}

export function WorkspaceNavigationButton({
    ref,
    open,
    onOpen,
}: {
    ref?: Ref<HTMLButtonElement>;
    open: boolean;
    onOpen: () => void;
}) {
    return (
        <div className="absolute start-1.5 top-3 z-10">
            <IconButton
                ref={ref}
                appearance="quiet"
                icon={<PanelLeft />}
                id="workspace-trigger"
                aria-label="Open navigation"
                aria-expanded={open}
                aria-controls="workspace-drawer"

                onClick={onOpen}
            />
        </div>
    );
}

export function WorkspaceSidebar({
    children,
    desktop,
    expanded,
    drawerOpen,
    onToggle,
    onClose,
    controls,
    profileName,
    destination,
}: {
    children: ReactNode;
    desktop: boolean;
    expanded: boolean;
    drawerOpen: boolean;
    onToggle: () => void;
    onClose: () => void;
    controls: string;
    profileName: string;
    destination: "chat" | "settings";
}) {
    const actionStyle = workspaceActionClassName;
    const labelStyle = workspaceLabelClassName(expanded);
    const settings = destination === "chat";
    const drawerLabel = settings
        ? "Settings navigation"
        : "Workspace navigation";
    const sidebar = (
        <nav
            aria-label={settings ? "Settings" : "Workspace"}
            className="flex h-full min-h-0 flex-col"
        >
            {settings ? (
                <div className="flex flex-wrap items-center justify-between px-3 py-3">
                    <Link
                        href="/dashboard"
                        aria-label="Exit Settings"
                        className="flex h-10 items-center gap-3 px-2 text-sm hover:bg-accent"
                    >
                        <ArrowLeft size={18} />
                        {expanded && "Back to chat"}
                    </Link>
                    {desktop && (
                        <IconButton
                            icon={<PanelLeft />}
                            appearance="quiet"
                            aria-label={
                                expanded ? "Collapse sidebar" : "Expand sidebar"
                            }
                            aria-controls={controls}
                            aria-expanded={expanded}
                            onClick={onToggle}
                        />
                    )}
                </div>
            ) : (
                desktop && (
                    <div className="flex shrink-0 items-center justify-between px-2.5 py-3">
                        <button
                            type="button"
                            className={cn("group", actionStyle)}
                            aria-label={
                                expanded ? "Collapse sidebar" : "Expand sidebar"
                            }
                            title={
                                expanded ? "Collapse sidebar" : "Expand sidebar"
                            }
                            aria-expanded={expanded}
                            aria-controls={controls}
                            onClick={onToggle}
                        >
                            <span className="relative grid size-11 shrink-0 place-items-center">
                                <XenonIcon
                                    size={32}
                                    className={cn(
                                        "motion-safe:transition-opacity",
                                        !expanded &&
                                            "group-hover:opacity-0 group-focus-visible:opacity-0"
                                    )}
                                />
                                <PanelLeft
                                    size={19}
                                    aria-hidden="true"
                                    className={cn(
                                        "absolute opacity-0 motion-safe:transition-opacity",
                                        !expanded &&
                                            "group-hover:opacity-100 group-focus-visible:opacity-100"
                                    )}
                                />
                            </span>
                            <span
                                className={cn(
                                    labelStyle,
                                    "font-editorial text-2xl"
                                )}
                            >
                                Xenon
                            </span>
                            <PanelLeft
                                size={17}
                                aria-hidden="true"
                                className={cn(
                                    "ms-auto me-3 shrink-0 motion-safe:transition-opacity",
                                    !expanded && "hidden"
                                )}
                            />
                        </button>
                    </div>
                )
            )}
            {children}
            <SidebarAccount
                expanded={expanded}
                profileName={profileName}
                destination={destination}
            />
        </nav>
    );
    return desktop ? (
        <aside
            className={cn(
                "hidden min-h-0 shrink-0 bg-[var(--compass-color-bg-sidebar)] md:block motion-safe:transition-[width] motion-safe:duration-200 motion-safe:ease-out",
                expanded ? "w-[264px]" : "w-[68px]"
            )}
        >
            {sidebar}
        </aside>
    ) : (
        <Drawer.Root
            open={drawerOpen}
            onOpenChange={(v) => {
                if (!v) {
                    onClose();
                    requestAnimationFrame(() =>
                        document.getElementById("workspace-trigger")?.focus()
                    );
                }
            }}
        >
            <Drawer.Content
                id="workspace-drawer"
                heading={drawerLabel}
                placement="left"
                dismissLabel="Close navigation"
                className="workspace-drawer"
            >
                {sidebar}
            </Drawer.Content>
        </Drawer.Root>
    );
}

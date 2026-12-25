"use client";

import { PanelLeft, X } from "lucide-react";
import { useSyncExternalStore, type ReactNode, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { XenonIcon } from "@/components/xenon-icon";
import { cn } from "@/lib/utils";
import { SidebarAccount } from "./sidebar-account";

export const workspaceClassName =
    "flex h-dvh min-w-0 bg-background text-foreground md:gap-3 md:p-3";
export const workspacePanelClassName =
    "relative flex min-w-0 flex-1 flex-col overflow-hidden bg-card md:rounded-panel md:border";
export const workspaceActionClassName =
    "relative h-11 w-full justify-start gap-0 overflow-hidden p-0";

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
        <Button
            ref={ref}
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Open navigation"
            aria-expanded={open}
            aria-controls="workspace-drawer"
            className="absolute start-2 top-1 z-10"
            onClick={onOpen}
        >
            <PanelLeft size={19} aria-hidden="true" />
        </Button>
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
            <div className="flex shrink-0 items-center justify-between border-b px-[9px] py-2">
                {desktop ? (
                    <Button
                        type="button"
                        variant="ghost"
                        className={cn("group", actionStyle)}
                        aria-label={
                            expanded ? "Collapse sidebar" : "Expand sidebar"
                        }
                        title={expanded ? "Collapse sidebar" : "Expand sidebar"}
                        aria-expanded={expanded}
                        aria-controls={controls}
                        onClick={onToggle}
                    >
                        <span className="relative grid size-11 shrink-0 place-items-center">
                            <XenonIcon
                                size={24}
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
                                "text-base font-semibold tracking-tight"
                            )}
                        >
                            Xenon
                        </span>
                        <PanelLeft
                            size={17}
                            aria-hidden="true"
                            className={cn(
                                "ms-auto me-3 shrink-0 opacity-0 motion-safe:transition-opacity",
                                expanded &&
                                    "group-hover:opacity-100 group-focus-visible:opacity-100"
                            )}
                        />
                    </Button>
                ) : (
                    <>
                        <span className="flex items-center gap-2.5 ps-3 text-base font-semibold tracking-tight">
                            <XenonIcon size={24} /> Xenon
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="Close navigation"
                            onClick={onClose}
                        >
                            <X size={18} aria-hidden="true" />
                        </Button>
                    </>
                )}
            </div>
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
                "hidden min-h-0 shrink-0 border border-card bg-muted md:block motion-safe:transition-[width,border-radius] motion-safe:duration-200 motion-safe:ease-out",
                expanded ? "w-64 rounded-panel lg:w-72" : "w-16 rounded-surface"
            )}
        >
            {sidebar}
        </aside>
    ) : (
        <Drawer
            id="workspace-drawer"
            label={drawerLabel}
            open={drawerOpen}
            onClose={onClose}
            className="bg-muted"
        >
            {sidebar}
        </Drawer>
    );
}

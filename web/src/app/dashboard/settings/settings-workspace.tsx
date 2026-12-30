"use client";

import { CircleUserRound, Cpu, KeyRound } from "lucide-react";

import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { NavigationItem } from "@johnlocke117/compass-ui";
import {
    useDesktopWorkspace,
    workspaceClassName,
    workspacePanelClassName,
    WorkspaceNavigationButton,
    WorkspaceSidebar,
} from "../workspace-sidebar";
import { settingsPaths } from "./paths";

const pages = [
    { href: settingsPaths.general, label: "Account", icon: CircleUserRound },
    { href: settingsPaths.models, label: "Model configurations", icon: Cpu },
    {
        href: settingsPaths.pats,
        label: "Personal access tokens",
        icon: KeyRound,
    },
];
export function SettingsWorkspace({
    profileName,
    children,
}: {
    profileName: string;
    children: ReactNode;
}) {
    const router = useRouter();
    const pathname = usePathname();
    const desktop = useDesktopWorkspace();
    const [sidebarExpanded, setSidebarExpanded] = useState(true);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const expanded = !desktop || sidebarExpanded;

    return (
        <div className={workspaceClassName}>
            <WorkspaceSidebar
                desktop={desktop}
                expanded={expanded}
                drawerOpen={drawerOpen}
                onToggle={() => setSidebarExpanded((open) => !open)}
                onClose={() => setDrawerOpen(false)}
                controls="settings-destinations"
                profileName={profileName}
                destination="chat"
            >
                <div
                    id="settings-destinations"
                    className="min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto overscroll-contain px-[9px] py-3"
                >
                    <h2
                        className={
                            expanded
                                ? "px-3 pt-4 pb-5 font-editorial text-[32px]"
                                : "sr-only"
                        }
                    >
                        Settings
                    </h2>
                    <ul className="grid gap-2">
                        {pages.map(({ href, label, icon: Icon }) => (
                            <li key={href}>
                                <NavigationItem
                                    aria-label={label}
                                    href={href}
                                    current={pathname === href}
                                    label={label}
                                    {...(expanded
                                        ? { layout: "history" as const }
                                        : {
                                              layout: "rail" as const,
                                              icon: <Icon />,
                                          })}
                                    onClick={(event) => {
                                        if (
                                            event.metaKey ||
                                            event.ctrlKey ||
                                            event.altKey ||
                                            event.shiftKey ||
                                            event.button !== 0
                                        )
                                            return;
                                        event.preventDefault();
                                        setDrawerOpen(false);
                                        router.push(href);
                                    }}
                                />
                            </li>
                        ))}
                    </ul>
                </div>
            </WorkspaceSidebar>
            <main className={workspacePanelClassName}>
                {!desktop && (
                    <WorkspaceNavigationButton
                        open={drawerOpen}
                        onOpen={() => setDrawerOpen(true)}
                    />
                )}
                <div
                    key={pathname}
                    className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
                >
                    <div className="mx-auto w-full max-w-[864px] px-4 pt-16 pb-8 md:px-8 md:pt-[88px] md:pb-16">
                        {children}
                    </div>
                </div>
            </main>
        </div>
    );
}

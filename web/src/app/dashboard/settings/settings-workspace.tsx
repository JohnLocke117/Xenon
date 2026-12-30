"use client";

import { CircleUserRound, Cpu, KeyRound } from "lucide-react";

import { usePathname } from "next/navigation";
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

const sections = [
    {
        id: "settings-general",
        title: "General",
        pages: [
            {
                href: settingsPaths.general,
                label: "Account",
                icon: CircleUserRound,
            },
        ],
    },
    {
        id: "settings-ai",
        title: "AI",
        pages: [
            {
                href: settingsPaths.models,
                label: "LLM Configurations",
                icon: Cpu,
            },
        ],
    },
    {
        id: "settings-developer",
        title: "Developer",
        pages: [
            {
                href: settingsPaths.pats,
                label: "Personal Access Tokens",
                icon: KeyRound,
            },
        ],
    },
];

export function SettingsWorkspace({
    profileName,
    children,
}: {
    profileName: string;
    children: ReactNode;
}) {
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
                    {sections.map(({ id, title, pages }) => (
                        <section
                            key={id}
                            aria-labelledby={id}
                            className="border-t pt-3 first:border-t-0 first:pt-0"
                        >
                            <h2
                                id={id}
                                className={
                                    expanded
                                        ? "mb-1 truncate px-3 text-xs font-semibold text-muted-foreground"
                                        : "sr-only"
                                }
                            >
                                {title}
                            </h2>
                            <ul className="grid grid-cols-1 gap-1">
                                {pages.map(({ href, label, icon: Icon }) => (
                                    <li key={href}>
                                        <NavigationItem
                                            aria-label={label}
                                            href={href}
                                            current={pathname === href}
                                            label={label}
                                            icon={<Icon />}
                                            layout={
                                                expanded ? "standard" : "rail"
                                            }
                                            onClick={() => setDrawerOpen(false)}
                                        />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    ))}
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
                    <div className="mx-auto w-full max-w-[864px] px-4 pt-16 pb-8 md:px-8 md:py-20">
                        {children}
                    </div>
                </div>
            </main>
        </div>
    );
}

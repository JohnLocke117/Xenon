import { useRouter } from "next/navigation";
import Link from "next/link";
import { DoorOpen, LogOut, Settings, ChevronDown } from "lucide-react";
import { DropdownMenu } from "@johnlocke117/compass-ui";
import { settingsPaths } from "./settings/paths";

export function SidebarAccount({
    expanded,
    profileName,
    destination,
}: {
    expanded: boolean;
    profileName: string;
    destination: "chat" | "settings";
}) {
    const router = useRouter();
    const name = profileName.trim() || "Account";
    const exitSettings = destination === "chat";
    const shortcutLabel = exitSettings ? "Exit Settings" : "Settings";
    const ShortcutIcon = exitSettings ? DoorOpen : Settings;

    return (
        <footer className="mx-2.5 flex flex-wrap items-center gap-1 border-t py-5">
            <DropdownMenu
                side="top"
                align="start"
                heading={name}
                menuLabel="Account"
                trigger={
                    <button
                        type="button"
                        className="flex h-10 min-w-0 flex-1 items-center gap-4 rounded-control px-1.5 text-sm hover:bg-accent"
                        aria-label={`User profile: ${name}`}
                    >
                        <span
                            aria-hidden
                            className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--compass-color-action-disabled-bg)] text-xs"
                            data-initials={name
                                .split(/ +/)
                                .slice(0, 2)
                                .map((word) => word[0])
                                .join("")
                                .toUpperCase()}
                        />
                        {expanded && (
                            <>
                                <span className="me-auto truncate">{name}</span>
                                <ChevronDown size={16} />
                            </>
                        )}
                    </button>
                }
                commands={[
                    {
                        id: "workspace",
                        label: shortcutLabel,
                        icon: <ShortcutIcon />,
                        onSelect: () =>
                            router.push(
                                exitSettings
                                    ? "/dashboard"
                                    : settingsPaths.general
                            ),
                    },
                    {
                        id: "logout",
                        label: "Sign out",
                        separatorBefore: true,
                        icon: <LogOut />,
                        onSelect: () => {
                            const form = document.getElementById("logout");
                            if (form instanceof HTMLFormElement)
                                form.requestSubmit();
                        },
                    },
                ]}
            />
            {!expanded && !exitSettings && (
                <Link
                    href={settingsPaths.general}
                    aria-label={shortcutLabel}
                    title={shortcutLabel}
                    className="grid size-10 place-items-center hover:bg-accent"
                >
                    <ShortcutIcon size={18} />
                </Link>
            )}
        </footer>
    );
}

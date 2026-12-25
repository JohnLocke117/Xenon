import { DoorOpen, LogOut, Settings, UserRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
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
    const [open, setOpen] = useState(false);
    const popupId = useId();
    const profile = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const logout = useRef<HTMLButtonElement>(null);
    const name = profileName.trim() || "Account";
    const exitSettings = destination === "chat";
    const shortcutLabel = exitSettings ? "Exit Settings" : "Settings";
    const ShortcutIcon = exitSettings ? DoorOpen : Settings;

    useEffect(() => {
        if (!open) return;
        logout.current?.focus();

        function dismiss(event: PointerEvent) {
            if (
                event.target instanceof Node &&
                !profile.current?.contains(event.target)
            )
                setOpen(false);
        }

        document.addEventListener("pointerdown", dismiss);
        return () => document.removeEventListener("pointerdown", dismiss);
    }, [open]);

    return (
        <footer
            className={cn(
                "relative shrink-0 border-t ps-[9px] pt-2 motion-safe:transition-[padding] motion-safe:duration-200 motion-safe:ease-out",
                expanded ? "pe-[3.5625rem] pb-2" : "pe-[9px] pb-14"
            )}
        >
            <div
                ref={profile}
                className="relative min-w-0"
                onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget))
                        setOpen(false);
                }}
                onKeyDown={(event) => {
                    if (open && event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        trigger.current?.focus();
                        setOpen(false);
                    }
                }}
            >
                <Button
                    ref={trigger}
                    type="button"
                    variant="selection"
                    className="h-11 w-full min-w-0 justify-start gap-0 overflow-hidden p-0"
                    title={name}
                    aria-label={`User profile: ${name}`}
                    aria-expanded={open}
                    aria-controls={popupId}
                    onClick={() => setOpen((shown) => !shown)}
                >
                    <span className="grid size-11 shrink-0 place-items-center">
                        <span className="grid size-7 place-items-center rounded-full bg-card">
                            <UserRound size={16} aria-hidden="true" />
                        </span>
                    </span>
                    <span
                        className={cn(
                            "min-w-0 truncate pe-2 motion-safe:transition-opacity",
                            expanded
                                ? "opacity-100 motion-safe:delay-75"
                                : "opacity-0"
                        )}
                    >
                        {name}
                    </span>
                </Button>
                <div
                    id={popupId}
                    hidden={!open}
                    className={cn(
                        "absolute bottom-full start-0 z-20 mb-2 rounded-surface border bg-card p-1 shadow-md",
                        expanded ? "w-full" : "w-36"
                    )}
                >
                    <Button
                        ref={logout}
                        form="logout"
                        type="submit"
                        variant="ghost"
                        className="w-full justify-start"
                    >
                        <LogOut size={16} aria-hidden="true" /> Log out
                    </Button>
                </div>
            </div>
            <Button
                asChild
                variant="selection"
                size="icon"
                className="absolute end-[9px] bottom-2"
            >
                <Link
                    href={exitSettings ? "/dashboard" : settingsPaths.general}
                    aria-label={shortcutLabel}
                    title={shortcutLabel}
                >
                    <ShortcutIcon size={18} aria-hidden="true" />
                </Link>
            </Button>
        </footer>
    );
}

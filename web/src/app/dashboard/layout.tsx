import type { ReactNode } from "react";
import Link from "next/link";
import { MessageSquare, Settings2 } from "lucide-react";
import { logout } from "@/app/actions/logout";
import { Button } from "@/components/ui/button";
import { XenonIcon } from "@/components/xenon-icon";

export default function DashboardLayout({ children }: { children: ReactNode }) {
    return (
        <div className="dashboard-shell min-h-screen">
            <form
                id="logout"
                action={async () => {
                    "use server";
                    await logout();
                }}
            />
            <header className="dashboard-chrome flex h-16 items-center justify-between border-b px-5 sm:px-8">
                <Link
                    href="/dashboard"
                    className="flex items-center gap-2 text-lg font-semibold tracking-tight"
                >
                    <XenonIcon size={24} />
                    Xenon
                </Link>
                <Button form="logout" type="submit" variant="outline" size="sm">
                    Log out
                </Button>
            </header>
            <div className="flex min-h-0 flex-col sm:flex-row">
                <nav
                    aria-label="Main navigation"
                    className="dashboard-chrome flex gap-2 border-b p-3 sm:min-h-[calc(100vh-4rem)] sm:w-56 sm:flex-col sm:border-r sm:border-b-0 sm:p-4"
                >
                    <Button
                        asChild
                        variant="ghost"
                        className="justify-start text-muted-foreground hover:text-foreground"
                    >
                        <Link href="/dashboard">
                            <MessageSquare size={17} aria-hidden="true" /> Chat
                        </Link>
                    </Button>
                    <Button
                        asChild
                        variant="ghost"
                        className="justify-start text-muted-foreground hover:text-foreground"
                    >
                        <Link href="/dashboard/settings">
                            <Settings2 size={17} aria-hidden="true" /> Settings
                        </Link>
                    </Button>
                </nav>
                <div className="min-w-0 flex-1">{children}</div>
            </div>
        </div>
    );
}

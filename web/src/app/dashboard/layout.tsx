import type { ReactNode } from "react";
import Link from "next/link";
import { MessageSquare, Settings2 } from "lucide-react";
import { logout } from "@/app/actions/logout";
import { Button } from "@/components/ui/button";

export default function DashboardLayout({ children }: { children: ReactNode }) {
    return (
        <div className="min-h-screen">
            <header className="flex h-16 items-center justify-between border-b px-5 sm:px-8">
                <Link
                    href="/dashboard"
                    className="text-lg font-semibold tracking-tight"
                >
                    Xenon<span className="text-muted-foreground">.</span>
                </Link>
                <form
                    id="logout"
                    action={async () => {
                        "use server";
                        await logout();
                    }}
                >
                    <Button variant="outline" size="sm">
                        Log out
                    </Button>
                </form>
            </header>
            <div className="flex min-h-[calc(100vh-4rem)] flex-col sm:flex-row">
                <nav
                    aria-label="Main navigation"
                    className="flex gap-2 border-b p-3 sm:w-56 sm:flex-col sm:border-r sm:border-b-0 sm:p-4"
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

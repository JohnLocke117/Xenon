import { DraftProvider } from "./drafts";
import type { ReactNode } from "react";
import { logout } from "@/app/actions/logout";

export const metadata = { title: "Chat | Xenon" };

export default function DashboardLayout({ children }: { children: ReactNode }) {
    return (
        <>
            <form
                id="logout"
                action={async () => {
                    "use server";
                    await logout();
                }}
            />
            <DraftProvider>{children}</DraftProvider>
        </>
    );
}

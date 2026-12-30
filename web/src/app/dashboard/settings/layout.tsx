import type { ReactNode } from "react";
import { config } from "@/lib/config";
import { Activity } from "../activity";
import { getSettingsAccount } from "./account";
import { SettingsWorkspace } from "./settings-workspace";

export const metadata = { title: "Settings | Xenon" };

export default async function SettingsLayout({
    children,
}: {
    children: ReactNode;
}) {
    const { user, deadline } = await getSettingsAccount();

    return (
        <>
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <SettingsWorkspace profileName={user.name}>
                {children}
            </SettingsWorkspace>
        </>
    );
}

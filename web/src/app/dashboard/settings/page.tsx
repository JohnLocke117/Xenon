import { redirect } from "next/navigation";
import { logout } from "@/app/actions/logout";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { loadPATPage, profile } from "@/lib/backend";
import { config } from "@/lib/config";
import type { XenonUser } from "@/types/xenon";
import { LLMConfigurations } from "./llm-configurations";
import { Activity } from "../activity";
import { PATManager, type PATMetadata } from "../pats/pat-manager";

export default async function SettingsPage() {
    const { response, deadline } = await profile("GET");
    const user: XenonUser = await response.json();
    const pats = await loadPATPage();
    if (pats.response.status === 401 || pats.response.status === 403)
        redirect("/login?expired=1");
    if (!pats.response.ok) throw Error("Could not load personal access tokens");
    const tokens: PATMetadata[] = await pats.response.json();
    return (
        <main className="mx-auto max-w-4xl px-5 py-10 sm:px-8 sm:py-14">
            <Activity
                deadline={Math.min(deadline, pats.deadline)}
                interval={config().auth.activity_seconds * 1000}
            />
            <p className="mb-2 text-xs font-semibold tracking-[0.18em] text-muted-foreground uppercase">
                Your account
            </p>
            <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
            <p className="mt-2 text-sm text-muted-foreground">
                Manage your profile and access to Xenon.
            </p>
            <div className="mt-8 space-y-5">
                <LLMConfigurations />
                <Card>
                    <CardHeader>
                        <CardTitle>Profile</CardTitle>
                        <CardDescription>
                            Update how you appear in Xenon.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <p className="mb-5 text-sm wrap-anywhere text-muted-foreground">
                            {user.email} · {user.role}
                        </p>
                        <form
                            className="flex max-w-lg flex-col items-start gap-3 sm:flex-row sm:items-end"
                            action={async (data) => {
                                "use server";
                                const name = String(
                                    data.get("name") ?? ""
                                ).trim();
                                if (name && name.length <= 255)
                                    await profile("PATCH", name);
                                redirect("/dashboard/settings");
                            }}
                        >
                            <label className="w-full space-y-2 text-sm font-medium">
                                <span>Display name</span>
                                <Input
                                    name="name"
                                    required
                                    maxLength={255}
                                    defaultValue={user.name}
                                />
                            </label>
                            <Button>Save</Button>
                        </form>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>Personal access tokens</CardTitle>
                        <CardDescription>
                            Create and manage tokens for direct API access.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <PATManager tokens={tokens} now={pats.now} />
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>Delete account</CardTitle>
                        <CardDescription>
                            Permanently remove your Xenon and Keycloak accounts.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <details className="text-sm">
                            <summary className="cursor-pointer text-red-300 hover:text-red-200">
                                Delete my account
                            </summary>
                            <form
                                className="mt-4 flex max-w-lg flex-col items-start gap-3"
                                action={async (data) => {
                                    "use server";
                                    if (data.get("confirm") !== "DELETE")
                                        return;
                                    await profile("DELETE");
                                    await logout();
                                }}
                            >
                                <label className="w-full space-y-2 font-medium">
                                    <span>Type DELETE to confirm</span>
                                    <Input
                                        name="confirm"
                                        required
                                        pattern="DELETE"
                                        autoComplete="off"
                                    />
                                </label>
                                <Button variant="destructive">
                                    Permanently delete my account
                                </Button>
                            </form>
                        </details>
                    </CardContent>
                </Card>
            </div>
        </main>
    );
}

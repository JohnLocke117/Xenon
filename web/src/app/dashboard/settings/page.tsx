import { revalidatePath } from "next/cache";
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
import { profile } from "@/lib/backend";
import { getSettingsAccount } from "./account";
import { settingsPaths } from "./paths";

export default async function SettingsPage() {
    const { user } = await getSettingsAccount();

    return (
        <>
            <h1 className="mb-6 text-2xl font-semibold tracking-tight sm:text-3xl">
                Account
            </h1>
            <div className="space-y-5">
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
                                if (name && name.length <= 255) {
                                    await profile("PATCH", name);
                                    revalidatePath(
                                        settingsPaths.general,
                                        "layout"
                                    );
                                }
                                redirect(settingsPaths.general);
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
                        <CardTitle>Delete account</CardTitle>
                        <CardDescription>
                            Permanently remove your Xenon and Keycloak accounts.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <details className="text-sm">
                            <summary className="cursor-pointer font-medium text-destructive hover:underline">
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
        </>
    );
}

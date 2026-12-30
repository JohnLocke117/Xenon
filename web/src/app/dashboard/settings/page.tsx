import { AccountRemoval } from "./account-removal";
import { Button, TextField } from "@johnlocke117/compass-ui";
import { Appearance } from "./appearance";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logout } from "@/app/actions/logout";

import { profile } from "@/lib/backend";
import { getSettingsAccount } from "./account";
import { settingsPaths } from "./paths";

export const metadata = { title: "Account | Xenon" };

export default async function SettingsPage() {
    const { user } = await getSettingsAccount();

    return (
        <>
            <h1 className="mb-2 font-editorial text-4xl sm:text-[40px]">
                Account
            </h1>
            <div className="divide-y [&>section]:space-y-6 [&>section]:pt-10 [&>section]:pb-12 [&>section>p]:text-muted-foreground">
                <section>
                    <h2 className="font-editorial text-[28px]">Profile</h2>

                    <p className="mb-5 text-sm wrap-anywhere text-muted-foreground">
                        {user.email} · {user.role}
                    </p>
                    <form
                        className="grid max-w-[464px] grid-cols-1 items-end gap-4 sm:grid-cols-[minmax(0,380px)_auto] [&>button]:justify-self-start"
                        action={async (data) => {
                            "use server";
                            const name = String(data.get("name") ?? "").trim();
                            if (name && name.length <= 255) {
                                await profile("PATCH", name);
                                revalidatePath(settingsPaths.general, "layout");
                            }
                            redirect(settingsPaths.general);
                        }}
                    >
                        <TextField
                            label="Display name"
                            name="name"
                            required
                            maxLength={255}
                            defaultValue={user.name}
                        />
                        <Button type="submit">Save</Button>
                    </form>
                </section>
                <Appearance />
                <section>
                    <h2 className="font-editorial text-[28px]">
                        Delete account
                    </h2>
                    <p>Permanently remove your Xenon and Keycloak accounts.</p>

                    <AccountRemoval
                        removeAction={async (data) => {
                            "use server";
                            if (data.get("confirm") !== "DELETE") return;
                            await profile("DELETE");
                            await logout();
                        }}
                    />
                </section>
            </div>
        </>
    );
}

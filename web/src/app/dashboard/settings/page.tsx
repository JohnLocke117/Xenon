import { Button, TextField, Dialog } from "@johnlocke117/compass-ui";
import { Appearance } from "./appearance";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logout } from "@/app/actions/logout";

import { profile } from "@/lib/backend";
import { getSettingsAccount } from "./account";
import { settingsPaths } from "./paths";

export default async function SettingsPage() {
    const { user } = await getSettingsAccount();

    return (
        <>
            <h1 className="mb-10 font-editorial text-4xl sm:text-[40px]">
                Account
            </h1>
            <div className="divide-y [&>section]:space-y-5 [&>section]:py-10 [&>section:first-child]:pt-0">
                <section>
                    <h2 className="font-editorial text-[28px]">Profile</h2>
                    <p>Update how you appear in Xenon.</p>

                    <p className="mb-5 text-sm wrap-anywhere text-muted-foreground">
                        {user.email} · {user.role}
                    </p>
                    <form
                        className="flex max-w-lg flex-col items-start gap-3 sm:flex-row sm:items-end"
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

                    <Dialog.Root>
                        <Dialog.Trigger>
                            <Button appearance="secondary" intent="destructive">
                                Permanently delete my account
                            </Button>
                        </Dialog.Trigger>
                        <Dialog.Content
                            confirmation
                            heading="Delete account?"
                            description="This permanently removes your Xenon and Keycloak accounts."
                        >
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
                                <TextField
                                    label="Type DELETE to confirm"
                                    name="confirm"
                                    required
                                    pattern="DELETE"
                                    autoComplete="off"
                                />
                                <div className="flex flex-wrap gap-3">
                                    <Dialog.Close>
                                        <Button appearance="quiet">
                                            Cancel
                                        </Button>
                                    </Dialog.Close>
                                    <Button type="submit" intent="destructive">
                                        Permanently delete my account
                                    </Button>
                                </div>
                            </form>
                        </Dialog.Content>
                    </Dialog.Root>
                </section>
            </div>
        </>
    );
}

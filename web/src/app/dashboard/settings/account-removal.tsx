"use client";
import { Dialog, Button, TextField } from "@johnlocke117/compass-ui";
export function AccountRemoval({
    removeAction,
}: {
    removeAction: (data: FormData) => Promise<void>;
}) {
    return (
        <Dialog.Root>
            <Dialog.Trigger>
                <Button appearance="secondary" intent="destructive">
                    Permanently delete my account
                </Button>
            </Dialog.Trigger>
            <Dialog.Content
                className="x-dialog account-removal"
                confirmation
                heading="Delete account?"
                description="Your Xenon and Keycloak accounts will be permanently removed. This can’t be undone."
            >
                <form
                    className="flex flex-1 flex-col justify-between gap-4"
                    action={removeAction}
                >
                    <TextField
                        label="Type DELETE to confirm"
                        name="confirm"
                        required
                        pattern="DELETE"
                        autoComplete="off"
                    />
                    <div className="flex flex-wrap justify-end gap-3">
                        <Dialog.Close>
                            <Button appearance="quiet">Cancel</Button>
                        </Dialog.Close>
                        <Button type="submit" intent="destructive">
                            Permanently delete my account
                        </Button>
                    </div>
                </form>
            </Dialog.Content>
        </Dialog.Root>
    );
}

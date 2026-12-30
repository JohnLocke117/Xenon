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
                confirmation
                heading="Delete account?"
                description="This permanently removes your Xenon and Keycloak accounts."
            >
                <form
                    className="mt-4 flex max-w-lg flex-col items-start gap-3"
                    action={removeAction}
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

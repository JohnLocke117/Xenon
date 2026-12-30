import { Alert } from "@johnlocke117/compass-ui";
import { XenonIcon } from "@/components/xenon-icon";
import { continueWithKeycloak } from "./actions";
import type { AuthIntent } from "./intent";
import { AuthSubmit } from "./submit";

export function AuthLanding({
    intent,
    failed = false,
}: {
    intent: AuthIntent;
    failed?: boolean;
}) {
    return (
        <main className="flex min-h-dvh items-center justify-center px-6 py-12">
            <section
                className="flex max-w-md flex-col items-center gap-8 text-center"
                aria-labelledby="auth-title"
            >
                <XenonIcon size={64} />
                <h1
                    id="auth-title"
                    className="font-editorial text-[40px] leading-12"
                >
                    Log in to Xenon
                </h1>
                {failed ? (
                    <Alert
                        tone="error"
                        role="alert"
                        heading="Authentication didn’t complete."
                    >
                        Try again to continue.
                    </Alert>
                ) : intent === "expired" ? (
                    <Alert role="status" heading="Your session ended.">
                        Log in again to continue.
                    </Alert>
                ) : (
                    <p className="text-muted-foreground">
                        Continue to your workspace with Keycloak.
                    </p>
                )}
                <form
                    id="keycloak-entry"
                    action={continueWithKeycloak}
                    className="mt-4"
                >
                    <input type="hidden" name="intent" value={intent} />
                    <AuthSubmit />
                </form>
            </section>
        </main>
    );
}

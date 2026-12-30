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
    const hasNotice = failed || intent === "expired";
    return (
        <main
            className={`flex min-h-dvh items-center justify-center px-6 pt-12 ${hasNotice ? "pb-[max(3rem,6dvh)]" : "pb-[max(3rem,16dvh)]"}`}
        >
            <section
                className="flex w-full max-w-[464px] flex-col items-center gap-8 text-center"
                aria-labelledby="auth-title"
            >
                <XenonIcon size={64} />
                <h1
                    id="auth-title"
                    className="font-editorial text-[40px] leading-12"
                >
                    Log in to Xenon
                </h1>
                <p className="text-muted-foreground">
                    Continue to your workspace with Keycloak.
                </p>
                {failed ? (
                    <Alert
                        className="w-full text-start"
                        tone="error"
                        role="alert"
                        heading="Sign-in failed"
                    >
                        Try again to continue.
                    </Alert>
                ) : intent === "expired" ? (
                    <Alert
                        className="w-full text-start"
                        role="status"
                        heading="Session expired"
                    >
                        Your session ended. Log in again to continue.
                    </Alert>
                ) : null}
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

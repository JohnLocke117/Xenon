import Image from "next/image";
import wallpaper from "../../../assets/images/login-dash.jpg";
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
        <main className="xenon-auth-layout">
            <div className="relative min-w-0 bg-muted">
                <Image
                    src={wallpaper}
                    alt=""
                    fill
                    preload
                    unoptimized
                    className="object-cover"
                />
            </div>
            <section aria-labelledby="auth-title" className="xenon-auth-panel">
                <div className="xenon-auth-content">
                    <div className="mb-7 flex items-center gap-2.5 sm:mb-9">
                        <XenonIcon />
                        <span className="font-semibold">Xenon</span>
                    </div>
                    <div className="xenon-auth-enter">
                        <h1
                            id="auth-title"
                            className="text-3xl leading-tight font-semibold tracking-tight sm:text-4xl"
                        >
                            Log in to Xenon
                        </h1>
                        <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                            Log in to continue to your workspace.
                        </p>
                        {failed ? (
                            <p
                                role="alert"
                                className="mt-5 rounded-surface border bg-background p-3 text-sm text-destructive"
                            >
                                Authentication didn’t complete. Try again to
                                continue.
                            </p>
                        ) : intent === "expired" ? (
                            <p
                                role="status"
                                className="mt-5 rounded-surface border bg-background p-3 text-sm text-muted-foreground"
                            >
                                Your session ended. Log in again to continue.
                            </p>
                        ) : null}
                        <form
                            id="keycloak-entry"
                            action={continueWithKeycloak}
                            className="mt-7"
                        >
                            <input type="hidden" name="intent" value={intent} />
                            <AuthSubmit />
                        </form>
                    </div>
                </div>
            </section>
        </main>
    );
}

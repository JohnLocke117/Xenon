"use client";
import { useState } from "react";
import { Alert, IconButton } from "@johnlocke117/compass-ui";
import { X } from "lucide-react";
export function ExpiredNotice() {
    const [dismissed, setDismissed] = useState(false);
    if (dismissed) return null;
    return (
        <div className="relative w-full text-start">
            <Alert
                tone="info"
                role="status"
                className="min-h-16 items-center pe-16"
                heading="Session expired"
            >
                <span className="sr-only">
                    Your session ended. Log in again to continue.
                </span>
            </Alert>
            <div className="absolute end-3 top-1/2 -translate-y-1/2">
                <IconButton
                    aria-label="Dismiss session notice"
                    icon={<X />}
                    appearance="quiet"
                    onClick={() => {
                        setDismissed(true);
                        document
                            .querySelector<HTMLButtonElement>(
                                "#keycloak-entry button[type=submit]"
                            )
                            ?.focus();
                    }}
                />
            </div>
        </div>
    );
}

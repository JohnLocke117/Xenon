"use client";

import { ArrowRight } from "lucide-react";
import { useFormStatus } from "react-dom";
import { Button } from "@johnlocke117/compass-ui";

export function AuthSubmit() {
    const { pending } = useFormStatus();
    return (
        <Button
            type="submit"
            trailingIcon={<ArrowRight />}
            loading={pending}
            disabled={pending}
            aria-busy={pending}
        >
            {pending ? "Opening Keycloak…" : "Continue with Keycloak"}
        </Button>
    );
}

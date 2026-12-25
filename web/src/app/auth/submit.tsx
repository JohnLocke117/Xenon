"use client";

import { ArrowRight } from "lucide-react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";

export function AuthSubmit() {
    const { pending } = useFormStatus();
    return (
        <Button
            type="submit"
            className="h-12 w-full rounded-full px-5"
            disabled={pending}
            aria-busy={pending}
        >
            {pending ? "Opening Keycloak…" : "Continue with Keycloak"}
            <ArrowRight size={17} aria-hidden="true" className="ml-auto" />
        </Button>
    );
}

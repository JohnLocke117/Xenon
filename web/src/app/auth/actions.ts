"use server";

import { redirect } from "next/navigation";
import { signIn } from "@/auth";

export async function continueWithKeycloak(form: FormData) {
    const intent = form.get("intent");
    const authorization: Record<string, string> | undefined =
        intent === "signup"
            ? { prompt: "create" }
            : intent === "expired"
              ? { prompt: "login", max_age: "0" }
              : intent === "reauth"
                ? { prompt: "login" }
                : undefined;

    let destination: string;
    try {
        destination = await signIn(
            "keycloak",
            { redirect: false, redirectTo: "/dashboard" },
            authorization
        );
    } catch {
        destination =
            intent === "signup"
                ? "/auth/error?mode=signup"
                : intent === "expired"
                  ? "/auth/error?expired=1"
                  : intent === "reauth"
                    ? "/auth/error?reauth=1"
                    : "/auth/error";
    }
    redirect(destination);
}

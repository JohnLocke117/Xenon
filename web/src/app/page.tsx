import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AuthLanding } from "./auth/landing";
import { authIntent, type AuthQuery } from "./auth/intent";

export const metadata = { title: "Access Xenon" };

export default async function Home({
    searchParams,
}: {
    searchParams: Promise<AuthQuery>;
}) {
    const intent = authIntent(await searchParams);
    const reauthenticate = intent === "expired" || intent === "reauth";
    if (!reauthenticate && (await auth())) redirect("/dashboard");

    return <AuthLanding intent={intent} />;
}

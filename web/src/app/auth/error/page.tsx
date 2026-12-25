import { AuthLanding } from "../landing";
import { authIntent, type AuthQuery } from "../intent";

export const metadata = { title: "Try again | Xenon" };

export default async function AuthErrorPage({
    searchParams,
}: {
    searchParams: Promise<AuthQuery>;
}) {
    return <AuthLanding intent={authIntent(await searchParams)} failed />;
}

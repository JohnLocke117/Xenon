import { signIn } from "@/auth";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";

export default async function LoginPage({
    searchParams,
}: {
    searchParams: Promise<{ expired?: string }>;
}) {
    const { expired } = await searchParams;
    return (
        <main className="flex min-h-screen items-center justify-center px-5 py-16">
            <Card className="w-full max-w-md">
                <CardHeader className="space-y-3">
                    <Link href="/" className="mb-3 text-sm font-semibold">
                        Xenon<span className="text-muted-foreground">.</span>
                    </Link>
                    <CardTitle className="text-2xl">Welcome back</CardTitle>
                    <CardDescription>
                        Log in to continue to your workspace.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                    {expired && (
                        <p
                            role="status"
                            className="rounded-lg border p-3 text-sm text-muted-foreground"
                        >
                            Your session ended. Sign in again to continue.
                        </p>
                    )}
                    <form
                        action={async () => {
                            "use server";
                            await signIn("keycloak", {
                                redirectTo: "/dashboard",
                            });
                        }}
                    >
                        <Button type="submit" className="w-full">
                            Continue to log in
                        </Button>
                    </form>
                    <p className="text-sm text-muted-foreground">
                        Don&apos;t have an account?{" "}
                        <Link
                            className="text-foreground underline underline-offset-4"
                            href="/signup"
                        >
                            Sign up
                        </Link>
                    </p>
                    <Link
                        className="text-sm text-muted-foreground underline underline-offset-4"
                        href="/"
                    >
                        Back
                    </Link>
                </CardContent>
            </Card>
        </main>
    );
}

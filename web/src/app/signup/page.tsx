import Link from "next/link";
import { signIn } from "@/auth";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";

export default function SignupPage() {
    return (
        <main className="flex min-h-screen items-center justify-center px-5 py-16">
            <Card className="w-full max-w-md">
                <CardHeader className="space-y-3">
                    <Link href="/" className="mb-3 text-sm font-semibold">
                        Xenon<span className="text-muted-foreground">.</span>
                    </Link>
                    <CardTitle className="text-2xl">
                        Create your account
                    </CardTitle>
                    <CardDescription>
                        Get started with your Xenon workspace.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                    <form
                        action={async () => {
                            "use server";
                            await signIn("keycloak-registration", {
                                redirectTo: "/dashboard",
                            });
                        }}
                    >
                        <Button type="submit" className="w-full">
                            Continue to sign up
                        </Button>
                    </form>
                    <p className="text-sm text-muted-foreground">
                        Already have an account?{" "}
                        <Link
                            className="text-foreground underline underline-offset-4"
                            href="/login"
                        >
                            Log in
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

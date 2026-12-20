import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";

export default function Home() {
    return (
        <main className="flex min-h-screen items-center justify-center px-5 py-16">
            <Card className="w-full max-w-md">
                <CardHeader className="space-y-4">
                    <p className="text-sm font-semibold tracking-tight">
                        Xenon<span className="text-muted-foreground">.</span>
                    </p>
                    <CardTitle className="text-3xl tracking-tight">
                        A space for your ideas.
                    </CardTitle>
                    <CardDescription>
                        Welcome to your personal workspace.
                    </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                    <Button asChild>
                        <Link href="/login">Log in</Link>
                    </Button>
                    <Button asChild variant="outline">
                        <Link href="/signup">Create an account</Link>
                    </Button>
                </CardContent>
            </Card>
        </main>
    );
}

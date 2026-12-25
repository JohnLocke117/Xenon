"use client";

import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";

export default function TokenPageError({ retry }: { retry: () => void }) {
    return (
        <>
            <h1 className="mb-6 text-2xl font-semibold tracking-tight sm:text-3xl">
                Personal Access Tokens
            </h1>
            <Card>
                <CardHeader>
                    <CardTitle>Could not load personal access tokens</CardTitle>
                    <CardDescription>
                        Try loading your tokens again.
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    <Button type="button" variant="outline" onClick={retry}>
                        Try again
                    </Button>
                </CardContent>
            </Card>
        </>
    );
}

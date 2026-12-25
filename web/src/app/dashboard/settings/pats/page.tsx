import { redirect } from "next/navigation";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { loadPATPage } from "@/lib/backend";
import { PATManager, type PATMetadata } from "../../pats/pat-manager";

export default async function PersonalAccessTokensPage() {
    const { response, now } = await loadPATPage();
    if (response.status === 401 || response.status === 403)
        redirect("/login?expired=1");
    if (!response.ok) throw new Error("Could not load personal access tokens");
    const tokens: PATMetadata[] = await response.json();

    return (
        <>
            <h1 className="mb-6 text-2xl font-semibold tracking-tight sm:text-3xl">
                Personal Access Tokens
            </h1>
            <Card>
                <CardHeader>
                    <CardTitle>Manage tokens</CardTitle>
                    <CardDescription>
                        Create and manage tokens for direct API access.
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    <PATManager tokens={tokens} now={now} />
                </CardContent>
            </Card>
        </>
    );
}

import { redirect } from "next/navigation";

import { loadPATPage } from "@/lib/backend";
import { PATManager, type PATMetadata } from "../../pats/pat-manager";

export const metadata = { title: "Personal access tokens | Xenon" };

export default async function PersonalAccessTokensPage() {
    const { response, now } = await loadPATPage();
    if (response.status === 401 || response.status === 403)
        redirect("/login?expired=1");
    if (!response.ok) throw new Error("Could not load personal access tokens");
    const tokens: PATMetadata[] = await response.json();

    return (
        <>
            <h1 className="mb-8 font-editorial text-4xl sm:text-[40px]">
                Personal access tokens
            </h1>
            <p className="mb-14 text-muted-foreground">
                Use a personal access token to make requests to the Xenon API.
            </p>
            <PATManager tokens={tokens} now={now} />
        </>
    );
}

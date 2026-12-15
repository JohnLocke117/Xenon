import Link from "next/link";
import { redirect } from "next/navigation";
import { loadPATPage } from "@/lib/backend";
import { config } from "@/lib/config";
import { Activity } from "../activity";
import { PATManager, type PATMetadata } from "./pat-manager";

export default async function PATPage() {
    const { response, deadline, now } = await loadPATPage();
    if (response.status === 401 || response.status === 403)
        redirect("/login?expired=1");
    if (!response.ok) throw Error("Could not load personal access tokens");
    const tokens: PATMetadata[] = await response.json();
    return (
        <main>
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <p>
                <Link href="/dashboard">Back to dashboard</Link>
            </p>
            <h1>Personal access tokens</h1>
            <PATManager tokens={tokens} now={now} />
        </main>
    );
}

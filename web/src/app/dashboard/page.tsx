import { redirect } from "next/navigation";
import Link from "next/link";
import { logout } from "@/app/actions/logout";
import { profile } from "@/lib/backend";
import { config } from "@/lib/config";
import type { XenonUser } from "@/types/xenon";
import { Activity } from "./activity";

export default async function DashboardPage() {
    const { response, deadline } = await profile("GET");
    const user: XenonUser = await response.json();
    return (
        <main>
            <Activity
                deadline={deadline}
                interval={config().auth.activity_seconds * 1000}
            />
            <h1>Hello {user.name}!</h1>
            <p>
                {user.email} · {user.role}
            </p>
            <p>
                <Link href="/dashboard/pats">Personal access tokens</Link>
            </p>
            <form
                action={async (data) => {
                    "use server";
                    const name = String(data.get("name") ?? "").trim();
                    if (name && name.length <= 255)
                        await profile("PATCH", name);
                    redirect("/dashboard");
                }}
            >
                <label>
                    Display name{" "}
                    <input
                        name="name"
                        required
                        maxLength={255}
                        defaultValue={user.name}
                    />
                </label>
                <button>Save</button>
            </form>
            <form
                id="logout"
                action={async () => {
                    "use server";
                    await logout();
                }}
            >
                <button>Log out</button>
            </form>
            <details>
                <summary>Delete account</summary>
                <form
                    action={async (data) => {
                        "use server";
                        if (data.get("confirm") !== "DELETE") return;
                        await profile("DELETE");
                        await logout();
                    }}
                >
                    <p>
                        This permanently deletes your Xenon and Keycloak
                        accounts.
                    </p>
                    <label>
                        Type DELETE to confirm{" "}
                        <input name="confirm" required pattern="DELETE" />
                    </label>
                    <button>Permanently delete my account</button>
                </form>
            </details>
        </main>
    );
}

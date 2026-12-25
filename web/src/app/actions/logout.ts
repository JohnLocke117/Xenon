"use server";
import { signOut } from "@/auth";
import { redirect } from "next/navigation";
import { config } from "@/lib/config";
import { sessionId } from "@/lib/backend";
import { revoke } from "@/lib/store";

export async function logout(expired = false) {
    const id = await sessionId();
    const hint = id && (await revoke(id));
    await signOut({ redirect: false, redirectTo: "/" });
    const { auth, web } = config();
    if (!hint) redirect(expired ? "/login?expired=1" : "/?reauth=1");
    const url = new URL(auth.issuer + "/protocol/openid-connect/logout");
    url.searchParams.set("client_id", auth.web_client);
    url.searchParams.set("id_token_hint", hint);
    url.searchParams.set(
        "post_logout_redirect_uri",
        web.url + (expired ? "/login?expired=1" : "/")
    );
    redirect(url.toString());
}

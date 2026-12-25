import { cache } from "react";
import { profile } from "@/lib/backend";
import type { XenonUser } from "@/types/xenon";

export const getSettingsAccount = cache(async () => {
    const { response, deadline } = await profile("GET");
    const user: XenonUser = await response.json();
    return { user, deadline };
});

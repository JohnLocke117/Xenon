import { redirect } from "next/navigation";
import { settingsPaths } from "../settings/paths";

export default function PATPage() {
    redirect(settingsPaths.pats);
}

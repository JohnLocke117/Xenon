import { getSettingsAccount } from "../account";
import { LLMConfigurations } from "../llm-configurations";

export const metadata = { title: "Model configurations | Xenon" };

export default async function LLMConfigurationsPage() {
    await getSettingsAccount();

    return <LLMConfigurations />;
}

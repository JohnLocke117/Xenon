import { getSettingsAccount } from "../account";
import { LLMConfigurations } from "../llm-configurations";

export default async function LLMConfigurationsPage() {
    await getSettingsAccount();

    return <LLMConfigurations />;
}

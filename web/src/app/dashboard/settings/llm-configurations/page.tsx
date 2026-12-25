import { getSettingsAccount } from "../account";
import { LLMConfigurations } from "../llm-configurations";

export default async function LLMConfigurationsPage() {
    await getSettingsAccount();

    return (
        <>
            <h1 className="mb-6 text-2xl font-semibold tracking-tight sm:text-3xl">
                LLM Configurations
            </h1>
            <LLMConfigurations />
        </>
    );
}

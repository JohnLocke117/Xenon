import { getSettingsAccount } from "../account";
import { LLMConfigurations } from "../llm-configurations";

export default async function LLMConfigurationsPage() {
    await getSettingsAccount();

    return (
        <>
            <h1 className="mb-10 font-editorial text-4xl sm:text-[40px]">
                LLM Configurations
            </h1>
            <LLMConfigurations />
        </>
    );
}

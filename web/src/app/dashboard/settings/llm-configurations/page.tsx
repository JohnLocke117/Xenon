import { llmRequest } from "@/lib/backend";
import { CustomInstructions } from "../custom-instructions";
import { getSettingsAccount } from "../account";
import { LLMConfigurations } from "../llm-configurations";

export const metadata = { title: "Model configurations | Xenon" };

export default async function LLMConfigurationsPage() {
    await getSettingsAccount();

    const response = await llmRequest("instructions", "GET").catch(() => null);
    const saved: { instructions: string | null } | null = response?.ok
        ? await response.json()
        : null;

    return (
        <div className="space-y-10">
            <LLMConfigurations />
            <section
                aria-labelledby="custom-instructions"
                className="space-y-4 border-t pt-8"
            >
                <h2
                    id="custom-instructions"
                    className="font-editorial text-[28px]"
                >
                    Custom instructions
                </h2>
                <p className="text-sm text-muted-foreground">
                    Apply these instructions to future dashboard and API replies
                    across your account.
                </p>
                {saved ? (
                    <CustomInstructions
                        initialValue={saved.instructions ?? ""}
                    />
                ) : (
                    <p role="alert">Custom instructions could not be loaded.</p>
                )}
            </section>
        </div>
    );
}

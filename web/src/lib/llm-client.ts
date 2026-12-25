export type Provider = "openrouter" | "mock";

export type Parameters = {
    temperature: number | null;
    max_output_tokens: number | null;
};

export type LLMConfiguration = {
    id: string;
    name: string;
    description: string | null;
    provider: Provider;
    model: string;
    parameters: Parameters;
    has_credential: boolean;
    version: number;
};

export type ActiveConfiguration = {
    configuration: LLMConfiguration | null;
    switching_blocked: boolean;
};

export type Model = {
    id: string;
    name: string;
    context_window: number | null;
    max_output_tokens: number | null;
    input_price: string | null;
    output_price: string | null;
    reasoning: boolean | null;
    tools: boolean | null;
    structured_output: boolean | null;
    temperature: boolean | null;
    attachments: boolean | null;
    input_modalities: string[] | null;
    output_modalities: string[] | null;
};

export type Catalog = {
    models: Model[];
    freshness: "fresh" | "stale" | "unavailable";
};

export const providerName: Record<Provider, string> = {
    openrouter: "OpenRouter",
    mock: "Mock",
};

export async function llm<T>(
    path: string,
    method = "GET",
    body?: unknown,
    signal?: AbortSignal
): Promise<T> {
    const response = await fetch("/api/llm/" + path, {
        method,
        cache: "no-store",
        signal,
        headers:
            body === undefined
                ? undefined
                : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(
            problem?.detail ?? "LLM settings are temporarily unavailable."
        );
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
}

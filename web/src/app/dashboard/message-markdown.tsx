import { Fragment, useEffect, useState, type CSSProperties } from "react";
import { createCodePlugin, type HighlightResult } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { Streamdown } from "streamdown";
import { Button } from "@johnlocke117/compass-ui";

// The default GitHub red falls below 4.5:1 on Compass's subtle surface.
const code = createCodePlugin({
    themes: ["github-light-high-contrast", "github-dark-high-contrast"],
});
function CodeSample({
    source,
    language,
    streaming,
}: {
    source: string;
    language: string;
    streaming: boolean;
}) {
    const [tokens, setTokens] = useState<HighlightResult["tokens"]>();
    const [status, setStatus] = useState("");
    const label = language === "sql" ? "SQL" : language || "Code";
    useEffect(() => {
        if (streaming || !language) return;
        const supported = code
            .getSupportedLanguages()
            .find((name) => name === language);
        if (!supported) return;
        let active = true;
        const apply = (result: HighlightResult) => {
            if (active) setTokens(result.tokens);
        };
        const result = code.highlight(
            { language: supported, code: source, themes: code.getThemes() },
            apply
        );
        if (result) apply(result);
        return () => {
            active = false;
        };
    }, [language, source, streaming]);
    async function copy() {
        try {
            await navigator.clipboard.writeText(source);
            setStatus("Copied");
        } catch {
            setStatus("Copy failed. Select and copy the text manually.");
        }
    }
    return (
        <figure className="min-w-0 rounded-[var(--compass-radius-sm)] bg-muted px-4 pt-3 pb-4 text-muted-foreground">
            <figcaption className="flex flex-wrap items-center gap-2">
                <span className="me-auto">{label}</span>
                <span role="status">{status}</span>
                <Button size="sm" appearance="quiet" onClick={copy}>
                    Copy
                </Button>
            </figcaption>
            <pre
                tabIndex={0}
                role="region"
                aria-label={label}
                className="mt-4 overflow-auto text-foreground"
            >
                <code>
                    {tokens?.map((line, i) => (
                        <Fragment key={i}>
                            {i > 0 && "\n"}
                            {line.map((token) => (
                                <span
                                    key={token.offset}
                                    style={token.htmlStyle as CSSProperties}
                                >
                                    {token.content}
                                </span>
                            ))}
                        </Fragment>
                    )) ?? source}
                </code>
            </pre>
        </figure>
    );
}
function markdownComponents(
    streaming: boolean
): import("streamdown").StreamdownProps["components"] {
    return {
        pre: ({ node, children }) => {
            const block = node?.children[0];
            if (
                block?.type !== "element" ||
                block.tagName !== "code" ||
                block.children[0]?.type !== "text"
            )
                return <pre>{children}</pre>;
            const language = String(block.properties.className ?? "")
                .replace(/^language-/, "")
                .toLowerCase();
            const source = block.children[0].value;
            return (
                <CodeSample
                    key={streaming ? language : language + ":" + source}
                    source={source}
                    language={language}
                    streaming={streaming}
                />
            );
        },
    };
}
const partial = markdownComponents(true);
const complete = markdownComponents(false);
const markdownPlugins = {
    math: createMathPlugin({ singleDollarTextMath: true }),
};
const unsupportedMarkdownElements = ["img"];
export function MessageMarkdown({
    text,
    streaming = false,
}: {
    text: string;
    streaming?: boolean;
}) {
    return (
        <Streamdown
            className="transcript-prose min-w-0 wrap-anywhere overflow-x-auto"
            components={streaming ? partial : complete}
            plugins={markdownPlugins}
            isAnimating={streaming}
            skipHtml
            disallowedElements={unsupportedMarkdownElements}
        >
            {text}
        </Streamdown>
    );
}

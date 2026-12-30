import { createCodePlugin } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { Streamdown } from "streamdown";
import { CodeBlock } from "@johnlocke117/compass-ui";
const markdownComponents: import("streamdown").StreamdownProps["components"] = {
    pre: ({ node, children }) => {
        const code = node?.children[0];
        if (
            code?.type !== "element" ||
            code.tagName !== "code" ||
            code.children[0]?.type !== "text"
        )
            return <pre>{children}</pre>;
        const language = String(code.properties.className ?? "").replace(
            /^language-/,
            ""
        );
        return (
            <CodeBlock
                label={
                    language.toLowerCase() === "sql"
                        ? "SQL"
                        : language || "Code"
                }
                copyable
            >
                {code.children[0].value}
            </CodeBlock>
        );
    },
};
const markdownPlugins = {
    code: createCodePlugin({ themes: ["github-light", "github-dark"] }),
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
            components={markdownComponents}
            plugins={markdownPlugins}
            isAnimating={streaming}
            skipHtml
            disallowedElements={unsupportedMarkdownElements}
        >
            {text}
        </Streamdown>
    );
}

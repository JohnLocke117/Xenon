"use client";

import { Alert } from "@johnlocke117/compass-ui";
export default function TokenPageError({ retry }: { retry: () => void }) {
    return (
        <>
            <h1 className="mb-10 font-editorial text-4xl sm:text-[40px]">
                Personal Access Tokens
            </h1>
            <Alert
                tone="error"
                heading="Could not load personal access tokens"
                action={{ label: "Try again", onClick: retry }}
            >
                Try loading your tokens again.
            </Alert>
        </>
    );
}

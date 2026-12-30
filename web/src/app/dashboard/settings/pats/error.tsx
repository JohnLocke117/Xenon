"use client";

import { Alert } from "@johnlocke117/compass-ui";
export default function TokenPageError({ retry }: { retry: () => void }) {
    return (
        <>
            <h1 className="mb-10 font-editorial text-4xl sm:text-[40px]">
                Personal Access Tokens
            </h1>
            <p className="mb-8">
                Create and manage tokens for direct API access.
            </p>
            <Alert
                tone="error"
                heading="Couldn’t load your tokens"
                action={{ label: "Try again", onClick: retry }}
            >
                Try again to see the latest token status.
            </Alert>
        </>
    );
}

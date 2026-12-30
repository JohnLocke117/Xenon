"use client";

import { Alert } from "@johnlocke117/compass-ui";
export default function TokenPageError({ retry }: { retry: () => void }) {
    return (
        <>
            <h1 className="mb-8 font-editorial text-4xl sm:text-[40px]">
                Personal access tokens
            </h1>
            <p className="mb-14 text-muted-foreground">
                Use a personal access token to make requests to the Xenon API.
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

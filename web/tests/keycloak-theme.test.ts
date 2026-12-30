import { readFileSync, statSync } from "node:fs";
import { expect, test } from "vitest";

test("the standalone Keycloak theme has its layout, tokens and local assets", () => {
    const theme = readFileSync("src/app/theme.css", "utf8");
    const auth = readFileSync(
        "../infra/keycloak/xenon-login/resources/auth.css",
        "utf8"
    );
    expect(theme).toContain(".xenon-auth-layout");
    expect(theme).toContain(".xenon-auth-panel");
    for (const [, token] of auth.matchAll(/var\((--[\w-]+)\)/g)) {
        expect(theme).toContain(token + ":");
    }
    for (const [, asset] of auth.matchAll(/url\("\.\.\/([^"]+)"\)/g)) {
        const file = statSync("assets/" + asset);
        expect(file.isFile()).toBe(true);
        expect(file.size).toBeGreaterThan(0);
    }
});

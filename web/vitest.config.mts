import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
    resolve: {
        alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    test: {
        include: ["tests/**/*.test.{ts,tsx}"],
        restoreMocks: true,
        unstubGlobals: true,
        unstubEnvs: true,
        coverage: {
            include: ["src/**/*.{ts,tsx}"],
            exclude: ["src/**/*.d.ts"],
            reporter: ["text", "lcov"],
            thresholds: { lines: 81, branches: 81 },
        },
    },
});

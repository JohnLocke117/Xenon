export async function register() {
    if (
        process.env.NEXT_RUNTIME === "nodejs" &&
        process.env.NEXT_PHASE !== "phase-production-build"
    ) {
        const { config } = await import("./lib/config");
        process.env.AUTH_URL = config().web.url;
        const { startExpiryWorker } = await import("./lib/expiry");
        startExpiryWorker();
    }
}

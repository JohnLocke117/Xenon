import { config } from "./config";
import { sweep } from "./store";

const runtime = globalThis as typeof globalThis & {
    xenonExpiryTimer?: NodeJS.Timeout;
};

/** Schedule one sweep at a time, including across development reloads. */
export function startExpiryWorker() {
    if (runtime.xenonExpiryTimer) return;
    const interval = config().auth.sweep_seconds * 1000;
    function schedule() {
        runtime.xenonExpiryTimer = setTimeout(() => {
            void sweep()
                .catch(() => {
                    process.stderr.write('{"event":"expiry_failed"}\n');
                })
                .finally(schedule);
        }, interval).unref();
    }
    schedule();
}

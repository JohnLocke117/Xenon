export async function readBoundedBody(
    request: Request,
    maxBytes: number
): Promise<string | null> {
    if (Number(request.headers.get("Content-Length")) > maxBytes) return null;
    if (!request.body) return "";
    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const parts: string[] = [];
    let bytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                parts.push(decoder.decode());
                return parts.join("");
            }
            bytes += value.byteLength;
            if (bytes > maxBytes) {
                await reader.cancel().catch(() => undefined);
                return null;
            }
            parts.push(decoder.decode(value, { stream: true }));
        }
    } finally {
        reader.releaseLock();
    }
}

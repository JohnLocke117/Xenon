import { isPATMutation, proxyPAT } from "../proxy";

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ token_id: string }> }
) {
    if (!isPATMutation(request)) return new Response(null, { status: 403 });
    const { token_id: tokenId } = await params;
    return proxyPAT({ method: "DELETE", tokenId });
}

import { securityHeaders } from "@/proxy";

// Sharing from a phone is answered by the gateway itself (scripts/gateway.mjs). On the
// computer there is nothing here, and nothing is passed on to the worker.
export const dynamic = "force-dynamic";

const nothing = () =>
  Response.json(
    { error: { code: "not_found", message: "There is nothing here.", hint: "Open this on your phone." } },
    { status: 404, headers: { ...securityHeaders, "Cache-Control": "no-store" } },
  );

export { nothing as DELETE, nothing as GET, nothing as PATCH, nothing as POST, nothing as PUT };

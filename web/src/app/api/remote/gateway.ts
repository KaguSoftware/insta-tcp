import { request as httpRequest } from "node:http";

import { reject, securityHeaders } from "@/proxy";

// Phone access is managed by the gateway process (scripts/gateway.mjs). It is reached
// over a named pipe whose name and key run.mjs hands to this server, so no web page
// and nothing on the network can talk to it directly.

const json = (status: number, body: string) =>
  new Response(body, {
    status,
    headers: { ...securityHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const failure = (status: number, code: string, message: string, hint: string) =>
  json(status, JSON.stringify({ error: { code, message, hint } }));

const unavailable = () =>
  failure(503, "internal", "Phone access is not available.", "Close insa-url, then start it again.");

/** Relays one management request, after the same checks as every other one. */
export async function relay(request: Request, path: string): Promise<Response> {
  const refused = reject(request);
  if (refused) return refused;
  // The gateway already refuses these paths; this is the second lock on that door.
  if (request.headers.has("x-insa-via")) {
    return failure(403, "forbidden", "This request was blocked.", "Manage phones on the PC.");
  }

  const { INSA_GATEWAY_PIPE: socketPath, INSA_GATEWAY_KEY: key } = process.env;
  if (!socketPath || !key) return unavailable();

  const body = request.method === "PUT" ? await request.text() : "";
  if (body.length > 1024) {
    return failure(400, "bad_request", "The request was not valid.", "Reload the page.");
  }

  return new Promise((resolve) => {
    const upstream = httpRequest(
      {
        socketPath,
        method: request.method,
        path,
        headers: { "x-insa-key": key, "content-length": Buffer.byteLength(body) },
        agent: false,
        timeout: 10_000,
      },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => resolve(json(answer.statusCode ?? 502, Buffer.concat(chunks).toString())));
        answer.on("error", () => resolve(unavailable()));
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => resolve(unavailable()));
    upstream.end(body);
  });
}

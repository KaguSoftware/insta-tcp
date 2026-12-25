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

interface Target {
  socketPath: string | undefined;
  key: string | undefined;
  /** What to call it when it cannot be reached, and what to tell a phone that tries. */
  what: string;
  fromPhone: string;
  /** How long it may take to answer. */
  timeout?: number;
}

/** Relays one management request, after the same checks as every other one. */
export const relay = (request: Request, path: string): Promise<Response> =>
  relayTo(request, path, {
    socketPath: process.env.INSA_GATEWAY_PIPE,
    key: process.env.INSA_GATEWAY_KEY,
    what: "Phone access",
    fromPhone: "Manage phones on the PC.",
  });

export async function relayTo(request: Request, path: string, target: Target): Promise<Response> {
  const unavailable = () =>
    failure(503, "internal", `${target.what} is not available.`, "Close insa-url, then start it again.");
  const refused = reject(request);
  if (refused) return refused;
  // The gateway already refuses these paths; this is the second lock on that door.
  if (request.headers.has("x-insa-via")) {
    return failure(403, "forbidden", "This request was blocked.", target.fromPhone);
  }

  const { socketPath, key } = target;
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
        timeout: target.timeout ?? 10_000,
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

import { request as httpRequest, type IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { reject, securityHeaders } from "@/proxy";

// Streams /api/* to the worker. node:http rather than fetch: it has no response
// timeouts, follows no redirects and ignores proxy settings.

export const dynamic = "force-dynamic";

const WORKER_HOST = "127.0.0.1";
const workerPort = () => Number(process.env.INSA_WORKER_PORT) || 8210;

// Every path in the contract is made of these. No dots or percent signs means there
// is nothing that could be read as ".." or "/" further down.
const SAFE_PATH = /^\/api(\/[A-Za-z0-9_-]+)+$/;

const REQUEST_HEADERS = [
  "accept",
  "cache-control",
  "content-length",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "last-event-id",
  "origin",
  "range",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "user-agent",
  "x-insa",
];

const RESPONSE_HEADERS = [
  "accept-ranges",
  "allow",
  "cache-control",
  "content-disposition",
  "content-length",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
  "x-accel-buffering",
];

function failure(status: number, code: string, message: string, hint: string) {
  return Response.json(
    { error: { code, message, hint } },
    { status, headers: { ...securityHeaders, "Cache-Control": "no-store" } },
  );
}

function forwardedHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  // Ours to give, whatever the request carried: reject() has already checked it.
  if (process.env.INSA_APP_KEY) headers["x-insa-key"] = process.env.INSA_APP_KEY;
  // The worker only knows the real port. reject() has already vetted the origin, so
  // a development server on another port may speak for it.
  if (process.env.NODE_ENV === "development" && headers.origin) {
    headers.origin = "http://localhost:3000";
  }
  return headers;
}

function send(request: Request, path: string): Promise<IncomingMessage> {
  return new Promise((resolve, fail) => {
    const upstream = httpRequest({
      host: WORKER_HOST,
      port: workerPort(),
      method: request.method,
      path,
      headers: forwardedHeaders(request),
      agent: false,
    });
    // After the response has arrived these rejections are ignored by the promise;
    // the listener still has to exist so a late reset does not crash the server.
    upstream.on("error", fail);
    upstream.on("response", resolve);

    const abort = () => upstream.destroy();
    request.signal.addEventListener("abort", abort, { once: true });
    if (request.signal.aborted) abort();

    if (request.body) {
      const body = Readable.fromWeb(request.body as NodeReadableStream);
      body.on("error", abort);
      body.pipe(upstream);
    } else {
      upstream.end();
    }
  });
}

async function forward(request: Request): Promise<Response> {
  const refused = reject(request);
  if (refused) {
    refused.headers.set("cache-control", "no-store");
    return refused;
  }

  const { pathname, search } = new URL(request.url);
  if (!SAFE_PATH.test(pathname)) {
    return failure(404, "not_found", "There is nothing here.", "Reload the page.");
  }

  let upstream: IncomingMessage;
  try {
    upstream = await send(request, pathname + search);
  } catch {
    return failure(
      503,
      "internal",
      "The transcription service is not running.",
      "Close the app, then start it again.",
    );
  }

  // The worker says what may be kept (CONTRACT.md, Caching); without its word, nothing.
  const headers = new Headers({ ...securityHeaders, "Cache-Control": "no-store" });
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers[name];
    if (typeof value === "string") headers.set(name, value);
  }
  if (headers.get("content-type")?.startsWith("text/event-stream")) {
    headers.set("cache-control", "no-cache, no-transform");
  }

  const status = upstream.statusCode ?? 502;
  if (request.method === "HEAD" || status === 204 || status === 304) {
    upstream.resume();
    return new Response(null, { status, headers });
  }
  return new Response(Readable.toWeb(upstream) as ReadableStream, { status, headers });
}

export {
  forward as DELETE,
  forward as GET,
  forward as HEAD,
  forward as OPTIONS,
  forward as PATCH,
  forward as POST,
  forward as PUT,
};

import { NextResponse, type NextRequest } from "next/server";

// Both servers only listen on loopback, but any web page the user visits can still
// aim requests at them. These checks mirror the worker's (CONTRACT.md, Security).

// The desktop app chooses its own port and key; both are fixed for as long as this runs.
const APP_PORT = /^\d{2,5}$/.test(process.env.INSA_APP_PORT ?? "") ? process.env.INSA_APP_PORT! : "3000";
const APP_KEY = process.env.INSA_APP_KEY ?? "";
const isDev = process.env.NODE_ENV === "development";

/** The app's port, plus in development the port this server was actually started on. */
function allowedPorts(): string[] {
  const extra = isDev ? [process.env.INSA_DEV_PORT, process.env.PORT] : [];
  return [APP_PORT, ...extra.filter((port): port is string => !!port)];
}

const hosts = () => allowedPorts().flatMap((p) => [`127.0.0.1:${p}`, `localhost:${p}`]);

/** Compared in full, so that how long it takes says nothing about where it differs. */
function sameKey(given: string | null): boolean {
  if (given === null || given.length !== APP_KEY.length) return false;
  let different = 0;
  for (let i = 0; i < APP_KEY.length; i++) different |= given.charCodeAt(i) ^ APP_KEY.charCodeAt(i);
  return different === 0;
}

/** A 403 for a request that must not be served, otherwise null. */
export function reject(request: Request): Response | null {
  const { headers, method } = request;
  const allowed = hosts();
  const origin = headers.get("origin");
  const isApi = new URL(request.url).pathname.startsWith("/api/");
  const safe = method === "GET" || method === "HEAD";
  // Following a link to the app from another site is harmless: it only shows a page.
  const linkToPage =
    !isApi &&
    safe &&
    headers.get("sec-fetch-mode") === "navigate" &&
    headers.get("sec-fetch-dest") === "document";

  const ok =
    (!APP_KEY || sameKey(headers.get("x-insa-key"))) &&
    allowed.includes(headers.get("host")?.toLowerCase() ?? "") &&
    (origin === null || allowed.some((host) => origin === `http://${host}`)) &&
    (headers.get("sec-fetch-site")?.toLowerCase() !== "cross-site" || linkToPage) &&
    (safe || headers.get("x-insa") === "1");
  if (ok) return null;

  return Response.json(
    {
      error: {
        code: "forbidden",
        message: "This request was blocked.",
        hint: APP_KEY ? "Use the insa-url app." : `Use the app at http://localhost:${APP_PORT}.`,
      },
    },
    { status: 403, headers: securityHeaders },
  );
}

// Pages are prerendered, so scripts cannot carry a per-request nonce. Inline scripts
// (the theme script and the ones Next writes) are allowed; outside origins are not.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const securityHeaders: Record<string, string> = {
  "Content-Security-Policy": contentSecurityPolicy,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

export function proxy(request: NextRequest) {
  const refused = reject(request);
  if (refused) return refused;
  const response = NextResponse.next();
  for (const [name, value] of Object.entries(securityHeaders)) {
    response.headers.set(name, value);
  }
  return response;
}

// /api is left out on purpose: when the proxy runs, Next copies the request body into
// memory and cuts it off at 10 MB. The route handler calls reject() itself instead.
export const config = { matcher: ["/((?!api/).*)"] };

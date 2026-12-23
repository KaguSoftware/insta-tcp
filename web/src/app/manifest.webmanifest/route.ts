// For adding the app to a phone's home screen. A route rather than Next's manifest.ts
// convention, whose link tag is fetched without cookies, which the phone gateway
// refuses. layout.tsx links it with crossOrigin="use-credentials".
export const dynamic = "force-static";

export function GET() {
  return new Response(
    JSON.stringify({
      name: "insa-url",
      short_name: "insa-url",
      start_url: "/",
      display: "standalone",
      background_color: "#121211",
      theme_color: "#121211",
      icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
    }),
    { headers: { "Content-Type": "application/manifest+json" } },
  );
}

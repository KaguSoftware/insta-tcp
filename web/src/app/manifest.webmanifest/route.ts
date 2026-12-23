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
      icons: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    }),
    { headers: { "Content-Type": "application/manifest+json" } },
  );
}

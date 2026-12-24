import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Compression buffers server-sent events, and there is no network to save on.
  compress: false,
  poweredByHeader: false,
  // The build is inside the signed Mac app, and a file added there breaks its signature.
  // Pages are kept in memory instead.
  experimental: { isrFlushToDisk: false },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

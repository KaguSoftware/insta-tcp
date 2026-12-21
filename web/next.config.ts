import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Compression buffers server-sent events, and there is no network to save on.
  compress: false,
  poweredByHeader: false,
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

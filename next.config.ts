import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // cacheComponents is deliberately off (see DECISIONS.md, 2026-12-12): every page
  // renders per request, and route handlers keep `runtime` / `dynamic` segment config.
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

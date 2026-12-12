import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // cacheComponents is deliberately off: every page renders per request (no stale
  // balances), and route handlers keep `runtime` / `dynamic` segment config.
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

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // Stage 17: standalone output feeds the production image
  // (frontend/Dockerfile copies .next/standalone only).
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  webpack(config) {
    config.module.rules.push({
      test: /[\\/]app[\\/]globals\.css$/,
      enforce: "pre",
      use: ["@tailwindcss/turbopack"],
    });
    return config;
  },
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

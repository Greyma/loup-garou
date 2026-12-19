import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Build autonome pour Docker (image légère, `node server.js`)
  output: "standalone",
};

export default nextConfig;

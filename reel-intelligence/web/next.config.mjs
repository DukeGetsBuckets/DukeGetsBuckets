/** @type {import('next').NextConfig} */
const isDev = process.env.NODE_ENV === "development";
const backend = process.env.RI_BACKEND || "http://127.0.0.1:8765";

const config = {
  output: isDev ? undefined : "export",
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: true },
};

if (isDev) {
  config.rewrites = async () => [{ source: "/api/:path*", destination: `${backend}/api/:path*` }];
}

export default config;

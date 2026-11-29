import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* Optimasi Performa & Ringan */
  compress: true,
  poweredByHeader: false,
  reactStrictMode: true,
  webpack: (config) => {
    config.ignoreWarnings = [
      ...(config.ignoreWarnings || []),
      {
        module: /@opentelemetry\/instrumentation/,
        message: /Critical dependency: the request of a dependency is an expression/,
      },
    ];
    return config;
  },
  // Mengizinkan semua origin dinamis (semua IP lokal, semua domain tunnel, localhost, dsb)
  allowedDevOrigins: [
    '*',
    '*.razagopo.my.id',
    'cbt-muhipo.razagopo.my.id',
    '*.ngrok-free.app',
    '*.loca.lt',
    '*.trycloudflare.com',
  ],
  experimental: {
    proxyClientMaxBodySize: '200mb',
    serverActions: {
      bodySizeLimit: '200mb',
      allowedOrigins: [
        '*',
        '*.razagopo.my.id',
        'cbt-muhipo.razagopo.my.id',
        '*.ngrok-free.app',
        '*.loca.lt',
        '*.trycloudflare.com',
      ],
    },
  },
  // Header keamanan OWASP ketat (tanpa wildcard CORS Access-Control-Allow-Origin: *)
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;

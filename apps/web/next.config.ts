import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  images: {
    // Next 16 refuses to optimize images whose host resolves to a private IP,
    // as an SSRF guard. In development the API is exactly that — localhost:3333
    // — so catalog photos would render blank. Kept off in production, where the
    // API answers on a public hostname and the guard is doing real work.
    dangerouslyAllowLocalIP: process.env.NODE_ENV !== 'production',
    // Property photos live in object storage (S3/R2) in production; picsum is
    // only used by the seed data.
    remotePatterns: [
      { protocol: 'https', hostname: 'picsum.photos' },
      { protocol: 'https', hostname: 'fastly.picsum.photos' },
      { protocol: 'https', hostname: '**.r2.dev' },
      { protocol: 'https', hostname: '**.amazonaws.com' },
      { protocol: 'http', hostname: 'localhost', port: '9000' },
      // Imported listing photos are served by the API, not straight from the
      // bucket: the bucket also holds guests' WhatsApp media and stays private.
      { protocol: 'http', hostname: 'localhost', port: '3333' },
    ],
  },
};

export default nextConfig;

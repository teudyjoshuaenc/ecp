import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  images: {
    // Property photos live in object storage (S3/R2) in production; picsum is
    // only used by the seed data.
    remotePatterns: [
      { protocol: 'https', hostname: 'picsum.photos' },
      { protocol: 'https', hostname: 'fastly.picsum.photos' },
      { protocol: 'https', hostname: '**.r2.dev' },
      { protocol: 'https', hostname: '**.amazonaws.com' },
      { protocol: 'http', hostname: 'localhost', port: '9000' },
    ],
  },
};

export default nextConfig;

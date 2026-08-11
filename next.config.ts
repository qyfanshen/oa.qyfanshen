import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  /* 解决静态资源404问题 */
  assetPrefix: process.env.NODE_ENV === 'production' ? undefined : undefined,
  output: 'standalone',
};

export default nextConfig;
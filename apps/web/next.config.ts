import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@openmechanic/contracts', '@openmechanic/finance'],
  webpack(config) {
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      '.js': ['.ts', '.tsx', '.js'],
    };
    return config;
  },
  async rewrites() {
    const apiInternalUrl =
      process.env.API_INTERNAL_URL || 'http://127.0.0.1:4100';
    return [
      {
        source: '/api/v1/:path*',
        destination: `${apiInternalUrl}/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;

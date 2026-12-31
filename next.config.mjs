/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  allowedDevOrigins: ['127.0.0.1'],
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;

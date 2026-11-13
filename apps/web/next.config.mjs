/** @type {import('next').NextConfig} */
const nextConfig = {
  // The workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ["@lunar/contracts", "@lunar/catalog", "@lunar/scene3d", "@lunar/firstperson"],
};
export default nextConfig;

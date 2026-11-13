import { networkInterfaces } from "node:os";

// Let phones on the same Wi-Fi load the dev server: Next blocks dev requests from
// origins other than localhost unless they are listed here. Uses this machine's own
// LAN addresses, so nothing is hardcoded and it follows you between networks.
const lanAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === "IPv4" && !a.internal)
  .map((a) => a.address);

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ["@lunar/contracts", "@lunar/catalog", "@lunar/scene3d", "@lunar/firstperson"],
  allowedDevOrigins: lanAddresses,
};
export default nextConfig;

import { createApiClient } from "@lunar/contracts";

/**
 * Colleague live API (DEM / skyline / Sun–Earth via /mission/*).
 * Override with NEXT_PUBLIC_API_URL only if you need another host; set it to "" to force mocks.
 */
const LIVE_API = "https://3-134-32-98.sslip.io";

const configured = process.env.NEXT_PUBLIC_API_URL;
const baseUrl =
  configured === ""
    ? undefined
    : (configured?.replace(/\/$/, "") || LIVE_API);

const backupBaseUrl = process.env.NEXT_PUBLIC_BACKUP_API_URL?.replace(/\/$/, "") || undefined;

/** One client for the whole app. Defaults to the live sslip.io API, with optional 2-CPU backup failover. */
export const api = createApiClient({
  baseUrl,
  backupBaseUrl,
  layersUrl: process.env.NEXT_PUBLIC_LAYERS_URL || "/layers",
});

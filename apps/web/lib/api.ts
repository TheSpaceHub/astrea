import { createApiClient } from "@lunar/contracts";

/** One client for the whole app. Empty NEXT_PUBLIC_API_URL = mock data from fixtures. */
export const api = createApiClient({
  baseUrl: process.env.NEXT_PUBLIC_API_URL || undefined,
  layersUrl: process.env.NEXT_PUBLIC_LAYERS_URL || "/layers",
});

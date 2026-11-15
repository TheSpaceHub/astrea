import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "../src/client";
import bodiesFixture from "../fixtures/bodies.response.json";

describe("createApiClient backup failover", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fails over immediately to backupBaseUrl on primary 503 and sticks to backup during cooldown", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://primary.test")) {
        return new Response("upstream down", { status: 503 });
      }
      return new Response(JSON.stringify(bodiesFixture), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createApiClient({
      baseUrl: "https://primary.test",
      backupBaseUrl: "https://backup-2cpu.test",
      primaryTimeoutMs: 800,
      primaryCooldownMs: 30_000,
    });

    const res1 = await client.bodies({ utc: ["2026-01-01T00:00:00Z"] });
    expect(res1.samples.length).toBe(bodiesFixture.samples.length);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "https://primary.test/bodies", expect.any(Object));
    expect(fetchMock).toHaveBeenNthCalledWith(2, "https://backup-2cpu.test/bodies", expect.any(Object));

    // Second call during cooldown goes directly to backup without hitting primary.
    await client.bodies({ utc: ["2026-01-01T00:00:00Z"] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenNthCalledWith(3, "https://backup-2cpu.test/bodies", expect.any(Object));
  });

  it("fails over on primary network/timeout error without waiting for long retries", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://primary.test")) {
        throw new Error("The operation timed out");
      }
      return new Response(JSON.stringify(bodiesFixture), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createApiClient({
      baseUrl: "https://primary.test",
      backupBaseUrl: "https://backup-2cpu.test",
      primaryTimeoutMs: 800,
    });

    const res = await client.bodies({ utc: ["2026-01-01T00:00:00Z"] });
    expect(res.samples.length).toBe(bodiesFixture.samples.length);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

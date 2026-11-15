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

  it("keeps a slow but healthy primary (no failover while /health answers)", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url === "https://primary.test/health") return new Response('{"ok":true}', { status: 200 });
      if (url.startsWith("https://primary.test")) {
        await new Promise((r) => setTimeout(r, 300)); // slower than primaryTimeoutMs
      }
      return new Response(JSON.stringify(bodiesFixture), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = createApiClient({
      baseUrl: "https://primary.test",
      backupBaseUrl: "https://backup-2cpu.test",
      primaryTimeoutMs: 50,
    });
    const res = await client.bodies({ utc: ["2026-01-01T00:00:00Z"] });
    expect(res.samples.length).toBe(bodiesFixture.samples.length);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).toContain("https://primary.test/health");
    expect(urls.some((u) => u.startsWith("https://backup-2cpu.test"))).toBe(false);
  });

  it("abandons an unreachable primary (no answer, /health fails) for the backup quickly", async () => {
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://primary.test/health") throw new Error("Failed to fetch");
      if (url.startsWith("https://primary.test")) {
        // never answers on its own; rejects when aborted
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return new Response(JSON.stringify(bodiesFixture), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = createApiClient({
      baseUrl: "https://primary.test",
      backupBaseUrl: "https://backup-2cpu.test",
      primaryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });
    const t0 = Date.now();
    const res = await client.bodies({ utc: ["2026-01-01T00:00:00Z"] });
    expect(res.samples.length).toBe(bodiesFixture.samples.length);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toBe("https://backup-2cpu.test/bodies");
  });
});

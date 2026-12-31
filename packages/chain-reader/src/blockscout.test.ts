import { beforeEach, describe, expect, it, vi } from "vitest"
import { defaultResolverConfig } from "@whitehash/resolve"

const factories = vi.hoisted(() => ({ readFxhashCollections: vi.fn() }))

vi.mock("./ownership.js", () => factories)

import {
  bsFetch,
  discoverEvmCollectionsViaBlockscout,
  getEvmWalletTokensViaBlockscout,
} from "./blockscout.js"
import type { ChainReaderConfig } from "./types.js"

const config: ChainReaderConfig = { resolver: defaultResolverConfig() }

const PC = "0x546bc3cd5ff4b322df8339c6833b99285a6333e5e5f90a88ced57d9de7c345fc"
const COLLECTION = "0xfe38c07c5EF421B301Ba07Fc4C03041c848aF09e"
const OPEN_FORM = "0xF5D8c439B6b305952F1C3125965BC339959226d1"
const OTHER_NFT = "0x1111111111111111111111111111111111111111"

function factoryLogsResponse() {
  return {
    items: [
      {
        topics: [PC, "0x" + "1".padStart(64, "0"), "0x" + COLLECTION.slice(2).padStart(64, "0")],
        block_number: 24792053,
      },
      { topics: ["0xdeadbeef"], block_number: 1 }, // non-ProjectCreated log
    ],
    next_page_params: null,
  }
}

describe("discoverEvmCollectionsViaBlockscout", () => {
  it("extracts collections from ProjectCreated logs only", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify(factoryLogsResponse())),
    ) as unknown as typeof fetch

    const snap = await discoverEvmCollectionsViaBlockscout("eip155:8453", config, fetchImpl)
    expect(snap.collections).toHaveLength(1)
    expect(snap.collections[0]!.address).toBe(COLLECTION)
    expect(snap.collections[0]!.projectId).toBe("1")
    expect(snap.lastScannedBlock).toBe(24792053)
  })
})

describe("getEvmWalletTokensViaBlockscout", () => {
  beforeEach(() => {
    factories.readFxhashCollections
      .mockReset()
      .mockResolvedValue({ editions: [COLLECTION], openForm: [OPEN_FORM] })
  })

  const holdings = () =>
    vi.fn(async (url: string | URL) => {
      const u = String(url)
      if (u.includes("/logs")) return new Response(JSON.stringify(factoryLogsResponse()))
      if (u.includes("/nft"))
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "1",
                token: { address_hash: COLLECTION },
                metadata: {
                  name: "In the Folds #1",
                  iterationHash: "0xabc",
                  artifactUri: "onchfs://6dec/?fxhash=0xabc",
                  displayUri: "ipfs://QmD",
                },
              },
              {
                id: "47",
                token: { address_hash: OPEN_FORM },
                metadata: {
                  name: "SPACE WANDERER #47",
                  iterationHash: "0xdef",
                  artifactUri: "ipfs://QmArt/?fxhash=0xdef",
                },
              },
              // an NFT from a non-fxhash contract → filtered out
              { id: "9", token: { address_hash: OTHER_NFT }, metadata: { name: "bored thing" } },
            ],
            next_page_params: null,
          }),
        )
      throw new Error(`unexpected fetch ${u}`)
    }) as unknown as typeof fetch

  it("filters to fxhash collections and keeps fresh metadata as-is", async () => {
    const fetchImpl = holdings()
    const tokens = await getEvmWalletTokensViaBlockscout(
      "0x2ce8641036f22627402bd4b1b7d1ed8a8499b205",
      "eip155:8453",
      config,
      undefined,
      fetchImpl,
    )
    expect(tokens.map(token => token.name)).toEqual(["In the Folds #1", "SPACE WANDERER #47"])
    expect(tokens[0]!.assigned).toBe(true)
    // no stale metadata → no chain reads: only blockscout URLs fetched
    const urls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.map(c =>
      String(c[0]),
    )
    expect(urls.every(u => u.includes("blockscout"))).toBe(true)
  })

  it("includes the collections of a custom snapshot", async () => {
    factories.readFxhashCollections.mockResolvedValue({ editions: [], openForm: [] })
    const snapshot = {
      chainId: "eip155:8453" as const,
      lastScannedBlock: 0,
      collections: [{ address: COLLECTION.toLowerCase(), projectId: "1", createdAtBlock: 0 }],
    }
    const tokens = await getEvmWalletTokensViaBlockscout(
      "0x2ce8641036f22627402bd4b1b7d1ed8a8499b205",
      "eip155:8453",
      { ...config, evm: { snapshot } },
      undefined,
      holdings(),
    )
    expect(tokens.map(token => token.name)).toEqual(["In the Folds #1"])
  })

  it("falls back to the factory logs and says what is missing when no RPC answers", async () => {
    factories.readFxhashCollections.mockRejectedValue(new Error("RPC down"))
    const progress = vi.fn()
    const tokens = await getEvmWalletTokensViaBlockscout(
      "0x2ce8641036f22627402bd4b1b7d1ed8a8499b205",
      "eip155:8453",
      config,
      progress,
      holdings(),
    )
    expect(tokens.map(token => token.name)).toEqual(["In the Folds #1"])
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining("Open form projects") }),
    )
  })
})

describe("bsFetch", () => {
  function response(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers })
  }

  it("retries rate limits and returns the eventual success", async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(response(429))
        .mockResolvedValueOnce(response(429))
        .mockResolvedValueOnce(response(200, { ok: true })) as unknown as typeof fetch
      const pending = bsFetch<{ ok: boolean }>("https://example.test/api", fetchImpl)
      await vi.runAllTimersAsync()
      expect(await pending).toEqual({ ok: true })
      expect(fetchImpl).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("waits for the server's Retry-After hint", async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(response(429, {}, { "retry-after": "5" }))
        .mockResolvedValueOnce(response(200, { ok: true })) as unknown as typeof fetch
      const pending = bsFetch<{ ok: boolean }>("https://example.test/api", fetchImpl)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(fetchImpl).toHaveBeenCalledTimes(1) // still waiting out the hint
      await vi.advanceTimersByTimeAsync(1_500)
      expect(await pending).toEqual({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it("fails immediately on a client error that will not resolve itself", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(404)) as unknown as typeof fetch
    await expect(bsFetch("https://example.test/missing", fetchImpl)).rejects.toThrow(/404/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

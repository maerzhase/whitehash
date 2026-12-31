import { describe, expect, it, vi } from "vitest"
import { defaultResolverConfig } from "@whitehash/resolve"
import {
  discoverEvmProjectTokenRefsViaRpc,
  fetchEvmMetadata,
  getEvmWalletTokens,
  isEvmAddress,
} from "./evm.js"
import type { ChainReaderConfig } from "./types.js"
import type { PublicClient } from "viem"

describe("isEvmAddress", () => {
  it("accepts checksummed and lowercase 0x addresses", () => {
    expect(isEvmAddress("0x2ce8641036f22627402bd4b1b7d1ed8a8499b205")).toBe(true)
    expect(isEvmAddress("0x2ce8641036f22627402bD4b1B7d1ed8A8499b205")).toBe(true)
  })
  it("rejects Tezos and junk", () => {
    expect(isEvmAddress("KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE")).toBe(false)
    expect(isEvmAddress("0x123")).toBe(false)
  })
})

describe("discoverEvmProjectTokenRefsViaRpc", () => {
  it("enumerates a probed sequential FxGenArt721 supply without scanning logs", async () => {
    const contract = "0x50c04A6B066d659Fe2F66F6388Cf8dD394036632"
    const readContract = vi.fn(
      async ({ functionName, args }: { functionName: string; args?: readonly bigint[] }) => {
        if (functionName === "totalSupply") return 3n
        const tokenId = args?.[0]
        if (tokenId && tokenId >= 1n && tokenId <= 3n) return contract
        throw new Error("missing")
      },
    )
    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(20_000_000n),
      readContract,
    } as unknown as PublicClient

    const result = await discoverEvmProjectTokenRefsViaRpc(
      "eip155:8453",
      contract,
      { resolver: defaultResolverConfig() },
      client,
    )

    expect(result.strategy).toBe("sequential-supply")
    expect(result.tokens.map(token => token.tokenId)).toEqual(["1", "2", "3"])
  })

  it("finds deployment and orders token ids by mint log", async () => {
    const deployment = 10_786_145n
    const contract = "0x50c04A6B066d659Fe2F66F6388Cf8dD394036632"
    const getBytecode = vi.fn(async ({ blockNumber }: { blockNumber?: bigint }) =>
      (blockNumber ?? 0n) >= deployment ? "0x1234" : undefined,
    )
    const getLogs = vi.fn(async () => [
      { address: contract, blockNumber: deployment + 2n, logIndex: 1, args: { tokenId: 9n } },
      { address: contract, blockNumber: deployment + 1n, logIndex: 3, args: { tokenId: 4n } },
    ])
    const client = { getBytecode, getLogs } as unknown as PublicClient
    const config: ChainReaderConfig = {
      resolver: defaultResolverConfig(),
      evm: { maxBlock: 10_786_150 },
    }

    const result = await discoverEvmProjectTokenRefsViaRpc("eip155:8453", contract, config, client)

    expect(result.deploymentBlock).toBe(Number(deployment))
    expect(result.strategy).toBe("mint-logs")
    expect(result.tokens.map(token => token.tokenId)).toEqual(["4", "9"])
    expect(getLogs).toHaveBeenCalledOnce()
  })
})

describe("fetchEvmMetadata", () => {
  it("waits only once for an IPFS folder no gateway can find", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort())
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("aborted"))
    try {
      const config = { resolver: defaultResolverConfig() }
      const unreachable = new Set<string>()
      await fetchEvmMetadata("ipfs://QmLost/1/metadata.json", config, unreachable)
      expect([...unreachable]).toEqual(["QmLost"])
      const requests = fetchMock.mock.calls.length
      await expect(
        fetchEvmMetadata("ipfs://QmLost/2/metadata.json", config, unreachable),
      ).resolves.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(requests)
    } finally {
      timeout.mockRestore()
      fetchMock.mockRestore()
    }
  })
})

// Opt-in live integration test against a known Base holder. Set
// WHITEHASH_LIVE_TEST=1.
const live = process.env.WHITEHASH_LIVE_TEST === "1" ? describe : describe.skip
live("getEvmWalletTokens (live Base)", () => {
  it("lists open form tokens and recovers those without metadata", async () => {
    const holder = "0x45011F333d79Fc1f3595d47917513b555f6586ef"
    const tokens = await getEvmWalletTokens(holder, "eip155:8453", {
      resolver: defaultResolverConfig(),
    })
    // Scatterborn, whose token metadata was only on fxhash's server.
    const scatterborn = tokens.filter(
      token => token.contract === "0xEb0719A00da919646341C17f704F89d570888b16",
    )
    expect(scatterborn.length).toBeGreaterThanOrEqual(1)
    for (const token of scatterborn) {
      expect(token.name).toBe(`Scatterborn #${token.tokenId}`)
      expect(token.artifactUri).toContain(`fxhash=${token.iterationHash}`)
    }
  }, 60_000)

  // "In the Folds" — collection 0xfe38... on Base, holder owns iterations 1-3,
  // alongside tokens from other collections.
  const COLLECTION = "0xfe38c07c5ef421b301ba07fc4c03041c848af09e"
  const HOLDER = "0x2ce8641036f22627402bd4b1b7d1ed8a8499b205"

  const config: ChainReaderConfig = {
    resolver: defaultResolverConfig(),
  }

  it("reads owned tokens with resolvable metadata", async () => {
    const tokens = await getEvmWalletTokens(HOLDER, "eip155:8453", config)
    expect(tokens.length).toBeGreaterThanOrEqual(1)
    const collectionTokens = tokens.filter(token => token.contract.toLowerCase() === COLLECTION)
    expect(collectionTokens.length).toBeGreaterThanOrEqual(1)
    for (const t of collectionTokens) {
      expect(t.assigned).toBe(true)
      expect(t.iterationHash).toMatch(/^0x[0-9a-f]+$/i)
      expect(t.artifactUri).toMatch(/^(ipfs|onchfs):\/\//)
    }
  }, 120_000)
})

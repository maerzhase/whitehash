import { describe, expect, it, vi } from "vitest"
import { defaultResolverConfig } from "@whitehash/resolve"
import {
  discoverEvmProjectTokenRefsViaRpc,
  type FolderHistory,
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
  const contract = "0x50c04A6B066d659Fe2F66F6388Cf8dD394036632"

  /** A collection where only the given ids exist. */
  function collection(ids: number[], supply = ids.length): PublicClient {
    const exists = (id: bigint | undefined) => id !== undefined && ids.includes(Number(id))
    return {
      getBlockNumber: vi.fn().mockResolvedValue(20_000_000n),
      readContract: vi.fn(
        async ({ functionName, args }: { functionName: string; args?: readonly bigint[] }) => {
          if (functionName === "totalSupply") return BigInt(supply)
          if (exists(args?.[0])) return contract
          throw new Error("missing")
        },
      ),
      multicall: vi.fn(async ({ contracts }: { contracts: { args: readonly bigint[] }[] }) =>
        contracts.map(({ args }) =>
          exists(args[0])
            ? { status: "success", result: contract }
            : { status: "failure", error: new Error("execution reverted") },
        ),
      ),
    } as unknown as PublicClient
  }

  const discover = async (client: PublicClient) => {
    const config = { resolver: defaultResolverConfig() }
    const result = await discoverEvmProjectTokenRefsViaRpc("eip155:8453", contract, config, client)
    expect(result.strategy).toBe("sequential-supply")
    return result.tokens.map(token => token.tokenId)
  }

  it("enumerates a sequential supply without scanning logs", async () => {
    await expect(discover(collection([1, 2, 3]))).resolves.toEqual(["1", "2", "3"])
    await expect(discover(collection([0, 1, 2]))).resolves.toEqual(["0", "1", "2"])
  })

  it("finds the tokens that burned ids pushed past the supply", async () => {
    const ids = [1, 3, ...Array.from({ length: 600 }, (_, index) => index + 5)]
    await expect(discover(collection(ids))).resolves.toEqual(ids.map(String))
  })

  it("accepts a token that was minted after the supply was read", async () => {
    await expect(discover(collection([1, 2, 3], 2))).resolves.toEqual(["1", "2", "3"])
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
  const config = { resolver: defaultResolverConfig() }
  const read = (folder: string, file: number, folders: FolderHistory) =>
    fetchEvmMetadata(`ipfs://${folder}/${file}/metadata.json`, config, folders)

  it("gives up on an IPFS folder after two files time out", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort())
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("aborted"))
    try {
      const folders: FolderHistory = new Map()
      await read("QmLost", 1, folders)
      const perFile = fetchMock.mock.calls.length
      expect(perFile).toBeGreaterThan(0)
      await read("QmLost", 2, folders)
      expect(fetchMock).toHaveBeenCalledTimes(perFile * 2)
      await expect(read("QmLost", 3, folders)).resolves.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(perFile * 2)
    } finally {
      timeout.mockRestore()
      fetchMock.mockRestore()
    }
  })

  it("keeps reading a folder that served a file when others time out", async () => {
    const folders: FolderHistory = new Map()
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response('{"name":"ok"}'))
    const timeout = vi.spyOn(AbortSignal, "timeout")
    try {
      await read("QmSlow", 1, folders)
      timeout.mockReturnValue(AbortSignal.abort())
      fetchMock.mockRejectedValue(new Error("aborted"))
      for (const file of [2, 3, 4]) await read("QmSlow", file, folders)
      timeout.mockRestore()
      fetchMock.mockImplementation(async () => new Response('{"name":"late"}'))
      await expect(read("QmSlow", 5, folders)).resolves.toEqual({ name: "late" })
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

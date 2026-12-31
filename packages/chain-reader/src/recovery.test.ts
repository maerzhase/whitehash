import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ChainReaderConfig } from "./types.js"

const client = vi.hoisted(() => ({ multicall: vi.fn(), getCode: vi.fn() }))
const uris = vi.hoisted(() => ({ readTokenUris: vi.fn(), fetchEvmMetadata: vi.fn() }))

vi.mock("./evm.js", () => ({ makeEvmPublicClient: () => client, ...uris }))

import { buildEvmTokensRefreshingStale } from "./blockscout.js"
import { buildEvmArtifactUri, onchfsRootFromPointerCode, recoverEvmTokens } from "./recovery.js"

const config: ChainReaderConfig = {
  resolver: { ipfsGateways: ["https://ipfs.example"], onchfs: null },
}

// Genomes #2953 on Ethereum. The artifact URI is the one fxhash published in
// the token metadata before its server went offline.
const contract = "0xBb47F0ED4A7E3BffcA75660dFa3B053FB7FcE78E"
const tokenId = "2953"
const seed = "0x4d47331fb7ef118d98ff2c313fe79d2a6870a62ad078f625623d1122989b545e"
const minter = "0xb29DDe74b1ba90f3b21F12bA7ae7583976562EDD"
const root = "046f4712c2aaa344f82f1ef8ffed2ab8c9714819228e29c6a28cf67b14377f61"
const pointer = "0xFB678e45CC1c7064F1c481d56639f28a0E0F1F46"
const zeroAddress = "0x0000000000000000000000000000000000000000"
const publishedArtifactUri = `onchfs://${root}/?fxhash=${seed}&fxiteration=2953&fxminter=${minter}`

const ok = (result: unknown) => ({ status: "success", result })
const failed = (message: string) => ({ status: "failure", error: new Error(message) })
const contractState = (overrides: { seed?: string; pointer?: string; params?: string } = {}) => [
  ok([minter, overrides.seed ?? seed, overrides.params ?? "0x"]),
  ok(["0x", overrides.pointer ?? pointer]),
  ok("Genomes"),
]

beforeEach(() => {
  client.multicall.mockReset()
  client.getCode.mockReset().mockResolvedValue(`0x00${root}`)
  uris.readTokenUris.mockReset()
  uris.fetchEvmMetadata.mockReset()
})

describe("recoverEvmTokens", () => {
  it("rebuilds the published artifact URI from contract state", async () => {
    client.multicall.mockResolvedValue(contractState())

    await expect(recoverEvmTokens("eip155:1", config, [{ contract, tokenId }])).resolves.toEqual([
      {
        name: "Genomes #2953",
        iterationHash: seed,
        generatorUri: `onchfs://${root}`,
        artifactUri: publishedArtifactUri,
      },
    ])
  })

  it("keeps the seed but claims no code when the contract does not reference any", async () => {
    client.multicall.mockResolvedValue(contractState({ pointer: zeroAddress }))

    const [token] = await recoverEvmTokens("eip155:1", config, [{ contract, tokenId }])
    expect(token).toMatchObject({ iterationHash: seed, artifactUri: null, generatorUri: null })
    expect(client.getCode).not.toHaveBeenCalled()
  })

  it("leaves unminted tokens and unsupported contracts unrecovered, in order", async () => {
    const reverted = failed("The contract function reverted.")
    client.multicall.mockResolvedValue([
      ...contractState({ seed: `0x${"0".repeat(64)}` }),
      reverted,
      reverted,
      ok("Versioned"),
      ...contractState(),
    ])

    const tokens = await recoverEvmTokens("eip155:1", config, [
      { contract, tokenId: "9999" },
      { contract, tokenId: "1" },
      { contract, tokenId },
    ])
    expect(tokens.map(token => token?.name ?? null)).toEqual([null, null, "Genomes #2953"])
  })

  it("reads each project's generator pointer once", async () => {
    client.multicall.mockResolvedValue([...contractState(), ...contractState()])

    await recoverEvmTokens("eip155:1", config, [
      { contract, tokenId: "1" },
      { contract, tokenId: "2" },
    ])
    expect(client.getCode).toHaveBeenCalledOnce()
  })

  it("rejects on an RPC outage instead of reporting tokens as unrecoverable", async () => {
    client.multicall.mockResolvedValue([1, 2, 3].map(() => failed("HTTP request failed.")))

    await expect(recoverEvmTokens("eip155:1", config, [{ contract, tokenId }])).rejects.toThrow(
      "HTTP request failed.",
    )
  })
})

describe("open form failures", () => {
  const openForm = "0xF5D8c439B6b305952F1C3125965BC339959226d1"
  const items = [
    { contract, tokenId },
    { contract: openForm, tokenId: "104" },
  ]
  const reverted = failed("The contract function reverted.")

  beforeEach(() => {
    client.multicall
      .mockResolvedValueOnce([...contractState(), reverted, reverted, ok("WANDERER")])
      .mockResolvedValueOnce([failed("HTTP 503"), failed("HTTP 503")])
  })

  it("keeps fixed-edition tokens and reports the problem", async () => {
    const onError = vi.fn()
    const tokens = await recoverEvmTokens("eip155:8453", config, items, undefined, onError)
    expect(tokens.map(token => token?.name ?? null)).toEqual(["Genomes #2953", null])
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "HTTP 503" }),
    )
  })

  it("rejects when the caller does not handle the problem", async () => {
    await expect(recoverEvmTokens("eip155:8453", config, items)).rejects.toThrow("HTTP 503")
  })
})

describe("recovery helpers", () => {
  it("carries fx(params) bytes in the fragment", () => {
    expect(
      buildEvmArtifactUri({
        generatorUri: `onchfs://${root}`,
        seed,
        tokenId,
        minter,
        fxParams: "0xc0ffee",
      }),
    ).toBe(`${publishedArtifactUri}#0xc0ffee`)
  })

  it("accepts only a stop byte followed by one onchfs root", () => {
    expect(onchfsRootFromPointerCode(`0x00${root.toUpperCase()}`)).toBe(root)
    expect(onchfsRootFromPointerCode(`0x${root}`)).toBeNull()
    expect(onchfsRootFromPointerCode(`0x00${root}ff`)).toBeNull()
    expect(onchfsRootFromPointerCode(undefined)).toBeNull()
  })
})

describe("token building with unavailable metadata", () => {
  const metadataUri = "https://metadata.example/2953/metadata.json"

  it("recovers a token whose metadata host is gone", async () => {
    uris.readTokenUris.mockResolvedValue([metadataUri])
    uris.fetchEvmMetadata.mockResolvedValue(null)
    client.multicall.mockResolvedValue(contractState())

    const [token] = await buildEvmTokensRefreshingStale("eip155:1", config, [
      { contract, tokenId, metadata: null },
    ])
    expect(token).toMatchObject({
      name: "Genomes #2953",
      artifactUri: publishedArtifactUri,
      assigned: true,
      metadataUri,
      raw: null,
      recoveredFrom: "contract",
    })
  })

  it("does not touch tokens whose metadata is available", async () => {
    const metadata = { name: "Original", iterationHash: seed, artifactUri: "ipfs://QmArt/?a=1" }
    const [token] = await buildEvmTokensRefreshingStale("eip155:1", config, [
      { contract, tokenId, metadata },
    ])
    expect(token).toMatchObject({ name: "Original", artifactUri: "ipfs://QmArt/?a=1" })
    expect(token).not.toHaveProperty("recoveredFrom")
    expect(client.multicall).not.toHaveBeenCalled()
  })

  it("keeps available metadata unmarked when the contract adds nothing", async () => {
    client.multicall.mockResolvedValue(contractState({ pointer: zeroAddress }))
    const metadata = { name: "Original", iterationHash: seed }
    const [token] = await buildEvmTokensRefreshingStale("eip155:1", config, [
      { contract, tokenId, metadata },
    ])
    expect(token).toMatchObject({ name: "Original", artifactUri: null })
    expect(token).not.toHaveProperty("recoveredFrom")
  })

  it("replaces mint-time placeholder text", async () => {
    uris.readTokenUris.mockResolvedValue([metadataUri])
    uris.fetchEvmMetadata.mockResolvedValue(null)
    client.multicall.mockResolvedValue(contractState())

    const [token] = await buildEvmTokensRefreshingStale("eip155:1", config, [
      {
        contract,
        tokenId,
        metadata: { name: "[WAITING TO BE SIGNED]", description: "waiting to be signed by fxhash" },
      },
    ])
    expect(token).toMatchObject({ name: "Genomes #2953", description: null, assigned: true })
  })

  it("returns the metadata result and reports the problem when recovery fails", async () => {
    uris.readTokenUris.mockResolvedValue([metadataUri])
    uris.fetchEvmMetadata.mockResolvedValue(null)
    client.multicall.mockRejectedValue(new Error("RPC down"))
    const progress = vi.fn()

    const [token] = await buildEvmTokensRefreshingStale(
      "eip155:1",
      config,
      [{ contract, tokenId, metadata: null }],
      progress,
    )
    expect(token).toMatchObject({ assigned: false, artifactUri: null })
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ error: "Contract recovery unavailable: RPC down" }),
    )
  })
})

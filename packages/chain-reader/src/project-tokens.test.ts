import { defaultResolverConfig } from "@whitehash/resolve"
import { afterEach, describe, expect, it, vi } from "vitest"
import { readProjectTokens } from "./project-tokens.js"
import { TEZOS_NETWORKS } from "./networks.js"

const config = { resolver: defaultResolverConfig() }
const GENTK = TEZOS_NETWORKS["tezos:mainnet"].gentkContracts[1]!
const hex = (value: string) => Buffer.from(value).toString("hex")
const revealed = (id: number, name = `Scale #${id}`) => ({ name, iterationHash: `oo${id}` })

interface Chain {
  minted: number
  /** Ids the contract assigns to the project. */
  ids: number[]
  /** What TzKT lists by name. */
  listed: Record<number, object>
  /** Metadata documents the contract points at, for ids TzKT does not list. */
  onChain?: Record<number, object>
  listStatus?: number
}

function stubTezos(chain: Chain): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      const path = url.pathname
      if (path.includes("/bigmaps/ledger/keys/")) {
        return Response.json({
          value: { metadata: hex("ipfs://QmProject"), iterations_count: String(chain.minted) },
        })
      }
      if (path.endsWith("/QmProject")) return Response.json({ name: "Scale" })
      if (path.includes("/bigmaps/token_data/keys")) {
        return Response.json(path.includes(GENTK) ? chain.ids.map(String) : [])
      }
      const metadataKey = /token_metadata\/keys\/(\d+)$/.exec(path)?.[1]
      if (metadataKey) {
        return Response.json({ value: { token_info: { "": hex(`ipfs://QmToken${metadataKey}`) } } })
      }
      const document = /QmToken(\d+)$/.exec(path)?.[1]
      if (document) {
        const metadata = chain.onChain?.[Number(document)]
        return metadata ? Response.json(metadata) : new Response("", { status: 404 })
      }
      if (path === "/v1/tokens" && url.searchParams.has("metadata.name.as")) {
        if (chain.listStatus) return new Response("", { status: chain.listStatus })
        const tokens = url.searchParams.get("contract") === GENTK ? chain.listed : {}
        return Response.json(
          Object.entries(tokens).map(([tokenId, metadata]) => ({
            contract: { address: GENTK },
            tokenId,
            metadata,
          })),
        )
      }
      if (path === "/v1/tokens") return Response.json([{ metadata: null }])
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
}

const read = () => readProjectTokens({ chain: "tezos:mainnet", id: "v3:7" }, config)

afterEach(() => vi.unstubAllGlobals())

describe("readProjectTokens on Tezos", () => {
  it("adds iterations the index misses and drops another project of the same name", async () => {
    stubTezos({
      minted: 3,
      ids: [1, 2, 3],
      listed: { 1: revealed(1), 3: revealed(3), 90: revealed(90, "Scale #1") },
      onChain: { 2: revealed(2) },
    })
    const result = await read()
    expect(result.tokens.map(token => token.name)).toEqual(["Scale #1", "Scale #2", "Scale #3"])
    expect(result).toMatchObject({ name: "Scale", minted: 3, unread: [] })
  })

  it("leaves out ids that belong to another issuer version", async () => {
    stubTezos({
      minted: 2,
      ids: [1, 2, 50],
      listed: { 1: revealed(1) },
      onChain: { 2: revealed(2), 50: revealed(50, "Other #1") },
    })
    expect((await read()).tokens.map(token => token.tokenId)).toEqual(["1", "2"])
  })

  it("keeps an unreadable iteration visible", async () => {
    stubTezos({ minted: 2, ids: [1, 2], listed: { 1: revealed(1) } })
    const { tokens } = await read()
    expect(tokens).toMatchObject([
      { tokenId: "1", assigned: true },
      { tokenId: "2", assigned: false, raw: null },
    ])
  })

  it("fails instead of returning a listing cut short by the index", async () => {
    stubTezos({ minted: 1, ids: [1], listed: {}, listStatus: 400 })
    await expect(read()).rejects.toThrow("HTTP 400")
  })
})

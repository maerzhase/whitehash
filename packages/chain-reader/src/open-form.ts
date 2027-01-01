/**
 * Rebuild open form tokens whose metadata is offline.
 *
 * An open form contract stores each token's seed, its parent, and the metadata
 * location of every code version. For versions fxhash never finalized, that
 * location is the project's own metadata on IPFS, which names the generator.
 */
import type { Address, Hex, PublicClient } from "viem"
import { openFormTokenAbi } from "./abis.js"
import { type MulticallResult, throwIfNotAnswered } from "./multicall.js"
import { EVM_NETWORKS } from "./networks.js"
import type { RecoveredEvmToken } from "./recovery.js"
import type { ChainId } from "./types.js"

type EvmChain = Extract<ChainId, `eip155:${string}`>
type Item = { contract: string; tokenId: string }
type FetchMetadata = (uri: string) => Promise<Record<string, unknown> | null>

const READS_PER_CALL = 200
/** Contracts cap lineage at 40 generations by default. */
const MAX_LINEAGE = 1_000n
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

interface VersionCode {
  name: string | null
  generatorUri: string
}

/**
 * The render URI in the form fxhash published, with ancestors' seeds oldest
 * first. The minter is not in contract state; the zero address stands in for
 * it, as in the contract's own `tokenURI`. fxhash's `parentHashesUpdate` is
 * omitted.
 */
export function buildOpenFormArtifactUri(input: {
  generatorUri: string
  seed: string
  tokenId: string
  ancestorSeeds: readonly string[]
}): string {
  const lineage = input.ancestorSeeds.length > 0 ? `#lineage=${input.ancestorSeeds.join(",")}` : ""
  return `${input.generatorUri}/?fxchain=BASE&fxiteration=${input.tokenId}&fxminter=${ZERO_ADDRESS}&fxhash=${input.seed}${lineage}`
}

function versionCode(metadata: Record<string, unknown> | null): VersionCode | null {
  // Project metadata says `generativeUri`; token metadata says `generatorUri`.
  const uri = metadata?.["generativeUri"] ?? metadata?.["generatorUri"]
  if (typeof uri !== "string" || !/^(ipfs|onchfs):\/\//.test(uri)) return null
  const name = metadata?.["name"]
  return {
    name: typeof name === "string" ? name.replace(/ #\d+$/, "") : null,
    generatorUri: uri.replace(/\/+$/, ""),
  }
}

/**
 * Recover tokens in place of `null` for every item that is an open form token.
 * Order-preserving; rejects only when the RPC itself fails.
 */
export async function recoverOpenFormTokens(
  client: PublicClient,
  chain: EvmChain,
  items: readonly Item[],
  fetchMetadata: FetchMetadata,
): Promise<(RecoveredEvmToken | null)[]> {
  const read = async (contracts: readonly unknown[]) => {
    const output: MulticallResult[] = []
    for (let offset = 0; offset < contracts.length; offset += READS_PER_CALL) {
      const results: readonly MulticallResult[] = await client.multicall({
        allowFailure: true,
        batchSize: 0,
        multicallAddress: EVM_NETWORKS[chain].multicall3,
        contracts: contracts.slice(offset, offset + READS_PER_CALL) as Parameters<
          PublicClient["multicall"]
        >[0]["contracts"],
      })
      throwIfNotAnswered(results)
      output.push(...results)
    }
    return output
  }
  const call = (contract: string, functionName: string, args: readonly bigint[]) => ({
    address: contract as Address,
    abi: openFormTokenAbi,
    functionName,
    args,
  })

  const state = await read(
    items.flatMap(({ contract, tokenId }) => [
      call(contract, "tokenInfo", [BigInt(tokenId)]),
      call(contract, "getTokenLineage", [BigInt(tokenId), MAX_LINEAGE]),
    ]),
  )
  const tokens = items.map((item, index) => {
    const info = state[index * 2]
    const lineage = state[index * 2 + 1]
    if (info?.status !== "success" || lineage?.status !== "success") return null
    const [, version, seed] = info.result as readonly [bigint, bigint, Hex, boolean]
    if (BigInt(seed) === 0n) return null
    // The contract lists the token itself first, then parent, grandparent, …
    const ancestors = (lineage.result as readonly [readonly bigint[], unknown])[0].slice(1)
    return { ...item, version, seed, ancestors: [...ancestors].reverse() }
  })
  const found = tokens.filter(token => token !== null)

  const versions = new Map(
    found.map(({ contract, version }) => [`${contract}:${version}`, { contract, version }]),
  )
  const versionInfos = await read(
    [...versions.values()].map(({ contract, version }) => call(contract, "versionInfo", [version])),
  )
  const code = new Map<string, VersionCode | null>()
  const unread = new Set<string>()
  await Promise.all(
    [...versions.keys()].map(async (key, index) => {
      const info = versionInfos[index]
      if (info?.status !== "success") return
      const [, , uri, last] = info.result as readonly [string, string, string, bigint, string]
      if (!uri) return
      // Once a version is finalized the location is a directory of token files.
      // Asked together, because each wait for a lost folder is long.
      const [project, token] = await Promise.all([
        fetchMetadata(uri),
        last > 0n ? fetchMetadata(`${uri}/${last}/metadata.json`) : null,
      ])
      const metadata = project ?? token
      if (!metadata) unread.add(key)
      code.set(key, versionCode(metadata))
    }),
  )

  const ancestorKeys = new Map(
    found.flatMap(({ contract, ancestors }) =>
      ancestors.map(id => [`${contract}:${id}`, { contract, id }] as const),
    ),
  )
  const ancestorInfos = await read(
    [...ancestorKeys.values()].map(({ contract, id }) => call(contract, "tokenInfo", [id])),
  )
  const ancestorSeeds = new Map(
    [...ancestorKeys.keys()].map((key, index) => {
      const info = ancestorInfos[index]
      return [
        key,
        info?.status === "success" ? (info.result as readonly [bigint, bigint, Hex])[2] : null,
      ]
    }),
  )

  return tokens.map(token => {
    if (!token) return null
    const { contract, tokenId, seed, version, ancestors } = token
    const source = code.get(`${contract}:${version}`) ?? null
    const seeds = ancestors.map(id => ancestorSeeds.get(`${contract}:${id}`) ?? null)
    // The ancestors shape the artwork, so a gap would render something else.
    const complete = seeds.every(item => item !== null)
    return {
      name: source?.name ? `${source.name} #${tokenId}` : null,
      iterationHash: seed,
      generatorUri: source?.generatorUri ?? null,
      artifactUri:
        source && complete
          ? buildOpenFormArtifactUri({
              generatorUri: source.generatorUri,
              seed,
              tokenId,
              ancestorSeeds: seeds as string[],
            })
          : null,
      ...(unread.has(`${contract}:${version}`) ? { generatorUnread: true as const } : {}),
    }
  })
}

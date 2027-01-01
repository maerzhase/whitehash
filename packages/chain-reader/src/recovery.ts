/**
 * Rebuild EVM tokens from contract state alone.
 *
 * Many FxGenArt721 collections point `tokenURI` at fxhash's metadata server,
 * which is offline. Three contract reads replace what that document carried for
 * rendering: `genArtInfo` holds the seed, minter, and fx(params) bytes, and
 * `metadataInfo` points at the onchfs root of the generator. No metadata host
 * or content gateway is involved.
 */
import { type Address, getAddress, type Hex, isHex } from "viem"
import { genArtAbi } from "./abis.js"
import { fetchEvmMetadata, type FolderHistory, makeEvmPublicClient } from "./evm.js"
import { EVM_NETWORKS } from "./networks.js"
import { throwIfNotAnswered } from "./multicall.js"
import { recoverOpenFormTokens } from "./open-form.js"
import type { ChainId, ChainReaderConfig } from "./types.js"

type EvmChain = Extract<ChainId, `eip155:${string}`>

const READS_PER_TOKEN = 3
const TOKENS_PER_BATCH = 150

export interface RecoveredEvmToken {
  name: string | null
  iterationHash: string
  /**
   * Null when the contract does not reference on-chain generator code. The seed
   * is still genuine, but the code location was only in the lost metadata.
   */
  artifactUri: string | null
  generatorUri: string | null
  /** The contract names where to find the code, but that could not be read. */
  generatorUnread?: true
}

/** Read the onchfs root out of an SSTORE2 contract: a STOP byte, then 32 bytes. */
export function onchfsRootFromPointerCode(code: string | undefined): string | null {
  const match = /^0x00([0-9a-f]{64})$/i.exec(code ?? "")
  return match ? match[1]!.toLowerCase() : null
}

/** Rebuild the render URI in the exact form fxhash wrote into token metadata. */
export function buildEvmArtifactUri(input: {
  generatorUri: string
  seed: string
  tokenId: string
  minter: string
  fxParams?: string
}): string {
  const params = input.fxParams && input.fxParams !== "0x" ? `#${input.fxParams}` : ""
  return `${input.generatorUri}/?fxhash=${input.seed}&fxiteration=${input.tokenId}&fxminter=${input.minter}${params}`
}

/**
 * Recover tokens from contract state. Order-preserving; an entry is null when
 * the token has no seed yet or its contract does not expose these reads.
 * Rejects only when the RPC itself fails. `folders` is as in
 * `fetchEvmMetadata`. With `onOpenFormError`, a failure that affects only open
 * form tokens is passed to it, and the other tokens are still returned.
 */
export async function recoverEvmTokens(
  chain: EvmChain,
  config: ChainReaderConfig,
  items: { contract: string; tokenId: string }[],
  folders?: FolderHistory,
  onOpenFormError?: (error: unknown) => void,
): Promise<(RecoveredEvmToken | null)[]> {
  if (items.length === 0) return []
  const client = makeEvmPublicClient(chain, config)
  const roots = new Map<Address, Promise<string | null>>()
  const generatorRoot = (pointer: Address): Promise<string | null> => {
    let root = roots.get(pointer)
    if (!root) {
      root = client.getCode({ address: pointer }).then(onchfsRootFromPointerCode)
      roots.set(pointer, root)
    }
    return root
  }

  const output: (RecoveredEvmToken | null)[] = []
  for (let offset = 0; offset < items.length; offset += TOKENS_PER_BATCH) {
    const batch = items.slice(offset, offset + TOKENS_PER_BATCH)
    const results = await client.multicall({
      allowFailure: true,
      batchSize: 0,
      multicallAddress: EVM_NETWORKS[chain].multicall3,
      contracts: batch.flatMap(item => {
        const address = getAddress(item.contract)
        return [
          {
            address,
            abi: genArtAbi,
            functionName: "genArtInfo" as const,
            args: [BigInt(item.tokenId)] as const,
          },
          { address, abi: genArtAbi, functionName: "metadataInfo" as const },
          { address, abi: genArtAbi, functionName: "name" as const },
        ]
      }),
    })
    throwIfNotAnswered(results)

    for (const [index, item] of batch.entries()) {
      const [info, metadata, name] = results.slice(
        index * READS_PER_TOKEN,
        (index + 1) * READS_PER_TOKEN,
      )
      if (info?.status !== "success") {
        output.push(null)
        continue
      }
      const [minter, seed, fxParams] = info.result as unknown as readonly [Address, Hex, Hex]
      if (!isHex(seed) || BigInt(seed) === 0n) {
        output.push(null)
        continue
      }
      const pointer =
        metadata?.status === "success"
          ? (metadata.result as unknown as readonly [Hex, Address])[1]
          : null
      const root = pointer && BigInt(pointer) !== 0n ? await generatorRoot(pointer) : null
      const generatorUri = root ? `onchfs://${root}` : null
      const projectName = name?.status === "success" ? String(name.result) : ""
      output.push({
        name: projectName ? `${projectName} #${item.tokenId}` : null,
        iterationHash: seed,
        generatorUri,
        artifactUri: generatorUri
          ? buildEvmArtifactUri({ generatorUri, seed, tokenId: item.tokenId, minter, fxParams })
          : null,
      })
    }
  }

  // Contracts from the open form factory answer different reads.
  const rest = items.flatMap((_, index) => (output[index] ? [] : [index]))
  if (rest.length > 0 && EVM_NETWORKS[chain].openFormFactory) {
    try {
      const recovered = await recoverOpenFormTokens(
        client,
        chain,
        rest.map(index => items[index]!),
        uri => fetchEvmMetadata(uri, config, folders),
      )
      rest.forEach((index, position) => {
        output[index] = recovered[position] ?? null
      })
    } catch (error) {
      if (!onOpenFormError) throw error
      onOpenFormError(error)
    }
  }
  return output
}

import { getEvmWalletTokens } from "./evm.js"
import { isEvmChain, isTezosChain } from "./networks.js"
import { getTezosWalletTokens } from "./tezos.js"
import type { ChainId, ChainReaderConfig, ProgressCallback, WhitehashToken } from "./types.js"

/** Enumerate one chain and surface errors to the caller. */
export async function getChainWalletTokens(
  address: string,
  chain: ChainId,
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<WhitehashToken[]> {
  if (isTezosChain(chain)) {
    return getTezosWalletTokens(address, chain, config, fetch, onProgress)
  }
  if (isEvmChain(chain)) {
    return getEvmWalletTokens(address, chain, config, onProgress)
  }
  return []
}

/**
 * Enumerate tokens across several chains. A failure on one chain is reported
 * through progress without discarding successful results from other chains.
 * Rejects when no chain could be read, so an outage is never mistaken for an
 * empty wallet.
 */
export async function getWalletTokens(
  address: string,
  chains: ChainId[],
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<WhitehashToken[]> {
  const failures: { chain: ChainId; message: string; cause: unknown }[] = []
  const results = await Promise.all(
    chains.map(async chain => {
      try {
        return await getChainWalletTokens(address, chain, config, onProgress)
      } catch (err) {
        const message = String(err instanceof Error ? err.message : err)
        failures.push({ chain, message, cause: err })
        onProgress?.({ chain, phase: "done", message: `Failed: ${message}`, error: message })
        return []
      }
    }),
  )
  if (failures.length > 0 && failures.length === chains.length) {
    throw new AggregateError(
      failures.map(failure => failure.cause),
      `Could not read wallet tokens: ${failures
        .map(failure => `${failure.chain}: ${failure.message}`)
        .join("; ")}`,
    )
  }
  return results.flat()
}

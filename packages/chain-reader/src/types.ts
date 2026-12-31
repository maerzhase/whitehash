import type { ResolverConfig } from "@whitehash/resolve"
import type { CaptureMode, CaptureSettings, CaptureTriggerMode, ChainId } from "@whitehash/core"

export {
  MAINNET_CHAINS,
  TESTNET_CHAINS,
  type ChainId,
  type NetworkMode,
  type WhitehashToken,
} from "@whitehash/core"

/** Backwards-compatible chain-reader names for shared capture contracts. */
export type ProjectCaptureMode = CaptureMode
export type ProjectCaptureTriggerMode = CaptureTriggerMode
export type ProjectCaptureSettings = CaptureSettings

export interface EvmSnapshotCollection {
  address: string
  projectId: string
  createdAtBlock: number
}

export interface EvmSnapshot {
  chainId: ChainId
  /** Highest block scanned when this snapshot was generated. */
  lastScannedBlock: number
  collections: EvmSnapshotCollection[]
}

export interface ChainReaderConfig {
  resolver: ResolverConfig
  /** Override TzKT base URLs per Tezos network. */
  tzkt?: Partial<Record<"tezos:mainnet" | "tezos:ghostnet", string>>
  evm?: {
    /**
     * How to enumerate EVM ownership. "blockscout" (default) uses the
     * open-source Blockscout indexer's public instances — fast, full history —
     * and falls back to "rpc" if unreachable. "rpc" reads current contract
     * state over JSON-RPC, without an indexer.
     */
    ownershipSource?: "blockscout" | "rpc"
    /** Override Blockscout instance base URLs per EVM network. */
    blockscout?: Partial<Record<ChainId, string>>
    /** Override RPC endpoints per EVM network. */
    rpcs?: Partial<Record<ChainId, string[]>>
    /** Max block span per getLogs call before adaptive halving, for log scans. */
    logChunkSize?: number
    /**
     * Collections to include in wallet reads besides those the factories list.
     * Addresses that are not readable token contracts are ignored.
     * With `maxBlock`, it seeds the log scan instead: `null` forces a full scan
     * from the network's deploy block, and the bundled snapshot is the default.
     */
    snapshot?: EvmSnapshot | null
    /**
     * Cap the highest block scanned (discovery + ownership) instead of using
     * the live chain head. Wallet reads then scan `Transfer` logs, which needs
     * an RPC with historical `eth_getLogs`. Primarily for tests and bounded
     * scans; tokens transferred after this block are not seen.
     */
    maxBlock?: number
  }
  /** Metadata-fetch parallelism. Default 8. */
  concurrency?: number
}

export interface ProgressEvent {
  chain: ChainId
  phase: "discover" | "ownership" | "metadata" | "done"
  message: string
  /** Tokens found so far on this chain, when known. */
  found?: number
  /** Set when a chain, or part of it, could not be read, so tokens or their artwork may be missing. */
  error?: string
}

export type ProgressCallback = (event: ProgressEvent) => void

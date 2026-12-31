/**
 * Scanning and validation behind `update-snapshot.ts`.
 *
 * Most keyless RPCs refuse historical `eth_getLogs` or cap it at a few hundred
 * blocks, so the scan uses its own provider list instead of the package's
 * defaults, with each provider's range limit and a pace it tolerates.
 */
import { createPublicClient, http, type PublicClient } from "viem"
import { issuerFactoryAbi } from "../src/abis.js"
import { collectionsFromProjectLogs } from "../src/evm.js"
import { CURATED_PROJECT_EXAMPLES } from "../src/examples.js"
import { EVM_NETWORKS } from "../src/networks.js"
import type { ChainId, EvmSnapshot, EvmSnapshotCollection } from "../src/types.js"

export type EvmChain = Extract<ChainId, `eip155:${string}`>

export interface HistoryRpc {
  url: string
  /** Widest `eth_getLogs` range the provider accepts. */
  maxRange: number
  requestsPerSecond: number
}

/** Keyless RPCs that still serve logs back to the factory deployments (checked December 2026). */
export const HISTORY_RPCS: Record<EvmChain, HistoryRpc> = {
  "eip155:1": {
    url: "https://mainnet.gateway.tenderly.co",
    maxRange: 1_400,
    requestsPerSecond: 6,
  },
  "eip155:11155111": {
    url: "https://sepolia.gateway.tenderly.co",
    maxRange: 1_400,
    requestsPerSecond: 6,
  },
  "eip155:8453": {
    url: "https://base.gateway.tenderly.co",
    maxRange: 9_000,
    requestsPerSecond: 6,
  },
  "eip155:84532": {
    url: "https://base-sepolia.gateway.tenderly.co",
    maxRange: 80_000,
    requestsPerSecond: 4,
  },
}

/** Stay behind the head so a reorg cannot leave a phantom collection. */
const HEAD_MARGIN = 300
/** Without new collections, rewrite a snapshot only once it is this old. */
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60

/** One line per error: viem's own messages embed the request and any HTML error page. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  if (error.name === "TimeoutError") return "timed out"
  const { status, details, shortMessage, cause } = error as Error & {
    status?: number
    details?: string
    shortMessage?: string
    cause?: { code?: string }
  }
  const reason = details && !/<(!doctype|html)/i.test(details) ? details : null
  const summary = status ? `HTTP ${status}` : (shortMessage ?? error.message)
  return [summary, reason, cause?.code].filter(Boolean).join(": ")
}

export function historyClient(chain: EvmChain): PublicClient {
  // Rate limits and brief outages are retried with doubling delays.
  return createPublicClient({
    transport: http(HISTORY_RPCS[chain].url, {
      retryCount: 6,
      retryDelay: 1_000,
      timeout: 30_000,
    }),
  })
}

export async function readCollections(
  client: PublicClient,
  chain: EvmChain,
  from: number,
  to: number,
): Promise<EvmSnapshotCollection[]> {
  const logs = await client.getLogs({
    address: EVM_NETWORKS[chain].issuerFactory,
    event: issuerFactoryAbi[0],
    fromBlock: BigInt(from),
    toBlock: BigInt(to),
  })
  return collectionsFromProjectLogs(logs)
}

/** Split an inclusive block range into inclusive windows of at most `size` blocks. */
export function blockWindows(from: number, to: number, size: number): [number, number][] {
  const windows: [number, number][] = []
  for (let start = from; start <= to; start += size) {
    windows.push([start, Math.min(start + size - 1, to)])
  }
  return windows
}

/** Run every window, starting them at a fixed pace. Rejects if any window fails. */
export async function scanWindows(
  windows: [number, number][],
  requestsPerSecond: number,
  read: (from: number, to: number) => Promise<EvmSnapshotCollection[]>,
  onProgress?: (done: number, total: number) => void,
): Promise<EvmSnapshotCollection[]> {
  const results: EvmSnapshotCollection[][] = []
  const started = Date.now()
  let next = 0
  let done = 0
  const worker = async (): Promise<void> => {
    while (next < windows.length) {
      const index = next++
      const wait = started + (index * 1_000) / requestsPerSecond - Date.now()
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
      const [from, to] = windows[index]!
      results[index] = await read(from, to)
      onProgress?.(++done, windows.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, windows.length) }, worker))
  return results.flat()
}

export function mergeCollections(
  previous: readonly EvmSnapshotCollection[],
  found: readonly EvmSnapshotCollection[],
): EvmSnapshotCollection[] {
  const merged = new Map(previous.map(item => [item.address.toLowerCase(), item]))
  for (const item of found) {
    const key = item.address.toLowerCase()
    if (!merged.has(key)) merged.set(key, item)
  }
  return [...merged.values()].sort(
    (a, b) => a.createdAtBlock - b.createdAtBlock || (a.address < b.address ? -1 : 1),
  )
}

/** Reasons a snapshot must not be committed. An empty scan is never a valid result. */
export function snapshotProblems(snapshot: EvmSnapshot): string[] {
  const problems: string[] = []
  if (snapshot.collections.length === 0) problems.push("no collections")
  const addresses = new Set(snapshot.collections.map(item => item.address.toLowerCase()))
  if (addresses.size !== snapshot.collections.length) problems.push("duplicate collections")
  for (const { name, ref, kind } of CURATED_PROJECT_EXAMPLES) {
    // Open-form projects come from another factory, so this scan never sees them.
    if (kind !== "evm-fixed-editions") continue
    if (ref.chain === snapshot.chainId && !addresses.has(ref.id.toLowerCase())) {
      problems.push(`known collection "${name}" is missing`)
    }
  }
  const { deployBlock } = EVM_NETWORKS[snapshot.chainId as EvmChain]
  if (
    snapshot.collections.some(
      item => item.createdAtBlock < deployBlock || item.createdAtBlock > snapshot.lastScannedBlock,
    )
  ) {
    problems.push("collection outside the scanned block range")
  }
  return problems
}

/**
 * Prove that the provider still serves old logs. Some answer pruned ranges with
 * an empty list, which would otherwise look like "nothing new".
 */
export async function assertServesHistory(
  client: PublicClient,
  chain: EvmChain,
  known: EvmSnapshotCollection,
): Promise<void> {
  const found = await readCollections(client, chain, known.createdAtBlock, known.createdAtBlock)
  if (!found.some(item => item.address.toLowerCase() === known.address.toLowerCase())) {
    throw new Error(
      `${new URL(HISTORY_RPCS[chain].url).host} no longer returns the ProjectCreated log at block ${known.createdAtBlock}`,
    )
  }
}

/**
 * Extend a snapshot to the current head. Returns null when nothing is worth
 * committing: no new collections and the previous scan is recent.
 */
export async function refreshSnapshot(
  chain: EvmChain,
  previous: EvmSnapshot,
  onProgress?: (done: number, total: number) => void,
  client: PublicClient = historyClient(chain),
): Promise<EvmSnapshot | null> {
  const { maxRange, requestsPerSecond } = HISTORY_RPCS[chain]
  const latestKnown = previous.collections.at(-1)
  if (latestKnown) await assertServesHistory(client, chain, latestKnown)

  // An empty snapshot carries no evidence that its blocks were really scanned.
  const from = latestKnown ? previous.lastScannedBlock + 1 : EVM_NETWORKS[chain].deployBlock
  const to = Number(await client.getBlockNumber()) - HEAD_MARGIN
  if (to < from) return null

  const found = await scanWindows(
    blockWindows(from, to, maxRange),
    requestsPerSecond,
    (start, end) => readCollections(client, chain, start, end),
    onProgress,
  )
  const collections = mergeCollections(previous.collections, found)
  const snapshot: EvmSnapshot = { chainId: chain, lastScannedBlock: to, collections }
  const problems = snapshotProblems(snapshot)
  if (problems.length > 0) {
    throw new Error(`Refusing the ${chain} snapshot: ${problems.join(", ")}`)
  }
  if (collections.length === previous.collections.length) {
    const scanned = await client.getBlock({ blockNumber: BigInt(previous.lastScannedBlock) })
    if (Date.now() / 1_000 - Number(scanned.timestamp) < MAX_AGE_SECONDS) return null
  }
  return snapshot
}

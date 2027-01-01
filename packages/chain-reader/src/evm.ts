/**
 * Read fxhash gentk tokens owned by an EVM address (Ethereum, Base) directly
 * via JSON-RPC — no indexer.
 *
 * Ownership normally comes from current contract state (see ownership.ts). For
 * a read capped at a past block it is derived from logs instead: collections
 * from the factory's `ProjectCreated` events, tokens from `Transfer` events
 * confirmed with `ownerOf`. FxGenArt721 does NOT implement ERC721Enumerable
 * (verified: supportsInterface(0x780e9d63) == false on the deployed Base impl).
 */
import {
  type Address,
  createPublicClient,
  fallback,
  getAddress,
  http,
  isAddress,
  type PublicClient,
  zeroAddress,
} from "viem"
import { genArtAbi, issuerFactoryAbi } from "./abis.js"
import { EVM_NETWORKS } from "./networks.js"
import {
  type OwnedToken,
  readableCollections,
  readFxhashCollections,
  readOwnedTokens,
  withKnownCollections,
} from "./ownership.js"
import { type MulticallResult, throwIfNotAnswered } from "./multicall.js"
import type {
  ChainId,
  ChainReaderConfig,
  EvmSnapshot,
  EvmSnapshotCollection,
  ProgressCallback,
  WhitehashToken,
} from "./types.js"

type EvmChain = Extract<ChainId, `eip155:${string}`>

// Keyless public RPCs commonly cap eth_getLogs at a 10,000-block range, so we
// default just under that. `getLogsAdaptive` halves further if an RPC is
// stricter. (Verified July 2026: base.org / drpc reject >10k.)
const DEFAULT_LOG_CHUNK = 9_000
const MULTICALL_BATCH = 500
// A gateway that accepts a request but never answers must not hold up contract
// recovery indefinitely.
const METADATA_TIMEOUT_MS = 30_000

export function isEvmAddress(address: string): boolean {
  return isAddress(address)
}

export function makeEvmPublicClient(chain: EvmChain, config: ChainReaderConfig): PublicClient {
  return makeClient(chain, config)
}

function makeClient(chain: EvmChain, config: ChainReaderConfig): PublicClient {
  const rpcs = config.evm?.rpcs?.[chain] ?? EVM_NETWORKS[chain].defaultRpcs
  return createPublicClient({
    transport: fallback(rpcs.map(url => http(url))),
  })
}

/**
 * getLogs across a block range with adaptive chunking: try the widest chunk,
 * halve on RPC error (range-limit / result-size). Owner-filtered result sets
 * are tiny, so wide chunks are usually accepted.
 */
export async function getLogsAdaptive<T>(
  fetchRange: (from: bigint, to: bigint) => Promise<T[]>,
  fromBlock: bigint,
  toBlock: bigint,
  initialChunk: bigint,
): Promise<T[]> {
  const out: T[] = []
  let from = fromBlock
  let chunk = initialChunk
  while (from <= toBlock) {
    const to = from + chunk - 1n > toBlock ? toBlock : from + chunk - 1n
    try {
      const logs = await fetchRange(from, to)
      out.push(...logs)
      from = to + 1n
      // gently grow back toward the initial chunk after a shrink
      if (chunk < initialChunk) chunk = chunk * 2n > initialChunk ? initialChunk : chunk * 2n
    } catch (err) {
      if (chunk <= 1n) throw err
      chunk = chunk / 2n
    }
  }
  return out
}

/** Convert decoded `ProjectCreated` logs into snapshot entries. */
export function collectionsFromProjectLogs(
  logs: readonly {
    args: { _projectId?: bigint; _genArtToken?: Address }
    blockNumber: bigint | null
  }[],
): EvmSnapshotCollection[] {
  const collections: EvmSnapshotCollection[] = []
  for (const log of logs) {
    const token = log.args._genArtToken
    if (!token) continue
    collections.push({
      address: getAddress(token),
      projectId: log.args._projectId?.toString() ?? "",
      createdAtBlock: Number(log.blockNumber ?? 0n),
    })
  }
  return collections
}

/**
 * Discover all FxGenArt721 collections created between `fromBlock` and the
 * chain head. Used by the snapshot script; also called incrementally at read
 * time to extend a stale snapshot.
 */
export async function discoverEvmCollections(
  chain: EvmChain,
  config: ChainReaderConfig,
  fromBlock?: number,
  client?: PublicClient,
): Promise<EvmSnapshot> {
  const network = EVM_NETWORKS[chain]
  const c = client ?? makeClient(chain, config)
  const maxBlock = config.evm?.maxBlock
  const head = maxBlock !== undefined ? BigInt(maxBlock) : await c.getBlockNumber()
  const start = BigInt(fromBlock ?? network.deployBlock)
  const chunk = BigInt(config.evm?.logChunkSize ?? DEFAULT_LOG_CHUNK)

  const logs = await getLogsAdaptive(
    (from, to) =>
      c.getLogs({
        address: network.issuerFactory,
        event: issuerFactoryAbi[0],
        fromBlock: from,
        toBlock: to,
      }),
    start,
    head,
    chunk,
  )

  return {
    chainId: chain,
    lastScannedBlock: Number(head),
    collections: collectionsFromProjectLogs(logs),
  }
}

async function loadSnapshot(
  chain: EvmChain,
  config: ChainReaderConfig,
): Promise<EvmSnapshot | null> {
  // Explicit snapshot (or explicit null = force full scan) wins.
  if (config.evm && "snapshot" in config.evm) return config.evm.snapshot ?? null
  // Otherwise try the bundled snapshot for the network.
  try {
    const mod = (await import(`../snapshots/${chain.replace(":", "-")}.json`, {
      with: { type: "json" },
    })) as { default: EvmSnapshot }
    return mod.default
  } catch {
    return null
  }
}

function chunked<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

async function findContractDeploymentBlock(
  client: PublicClient,
  address: Address,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<bigint> {
  const headCode = await client.getBytecode({ address, blockNumber: toBlock })
  if (!headCode || headCode === "0x") {
    throw new Error(`No contract code found for ${address} at block ${toBlock}`)
  }
  let low = fromBlock
  let high = toBlock
  while (low < high) {
    const middle = (low + high) / 2n
    const code = await client.getBytecode({ address, blockNumber: middle })
    if (code && code !== "0x") high = middle
    else low = middle + 1n
  }
  return low
}

/** How far past the supply to look for tokens that burned ids pushed up. */
const MAX_IDS_PAST_SUPPLY = 20_000

/**
 * The ids from `start` on that exist, until `count` are found. Ids are handed
 * out in order and never reused, so a burn leaves a gap and lowers the supply,
 * which puts the newest ids above it. Null when not all of them turn up.
 */
async function findExistingIds(
  client: PublicClient,
  chain: EvmChain,
  address: Address,
  start: number,
  count: number,
): Promise<number[] | null> {
  const found: number[] = []
  const end = start + count + MAX_IDS_PAST_SUPPLY
  for (let from = start; from < end && found.length < count; from += MULTICALL_BATCH) {
    const results: readonly MulticallResult[] = await client.multicall({
      allowFailure: true,
      batchSize: 0,
      multicallAddress: EVM_NETWORKS[chain].multicall3,
      contracts: Array.from({ length: MULTICALL_BATCH }, (_, index) => ({
        address,
        abi: genArtAbi,
        functionName: "ownerOf" as const,
        args: [BigInt(from + index)] as const,
      })),
    })
    throwIfNotAnswered(results)
    results.forEach((result, index) => {
      if (result.status === "success") found.push(from + index)
    })
  }
  // A token can be minted in the meantime, which makes it one more.
  return found.length >= count ? found : null
}

/**
 * Discover a collection's canonical token identities using only JSON-RPC.
 *
 * FxGenArt721 is not ERC721Enumerable, but deployed fxhash collections number
 * their tokens in order. We probe the zero/one-based boundary and check which
 * ids exist, so burned tokens are left out and the ones after them are not. Non-sequential contracts fall back to canonical ERC-721
 * mint logs; a bytecode binary search bounds that historical scan.
 */
export async function discoverEvmProjectTokenRefsViaRpc(
  chain: EvmChain,
  contract: string,
  config: ChainReaderConfig,
  publicClient?: PublicClient,
): Promise<{
  tokens: { contract: string; tokenId: string }[]
  strategy: "sequential-supply" | "mint-logs"
  deploymentBlock: number | null
  scannedToBlock: number
}> {
  if (!isAddress(contract)) throw new Error(`Not an EVM contract address: ${contract}`)
  const address = getAddress(contract)
  const network = EVM_NETWORKS[chain]
  const client = publicClient ?? makeClient(chain, config)
  const head =
    config.evm?.maxBlock !== undefined ? BigInt(config.evm.maxBlock) : await client.getBlockNumber()

  // FxGenArt721 deployments use a one-based token counter. Probe both possible
  // ERC-721 starts instead of assuming that convention. This turns discovery
  // into a handful of reads plus batched tokenURI calls.
  try {
    const supply = await client.readContract({
      address,
      abi: genArtAbi,
      functionName: "totalSupply",
    })
    const count = Number(supply)
    if (Number.isSafeInteger(count) && count >= 0) {
      if (count === 0) {
        return {
          tokens: [],
          strategy: "sequential-supply",
          deploymentBlock: null,
          scannedToBlock: Number(head),
        }
      }
      const zeroExists = await client
        .readContract({ address, abi: genArtAbi, functionName: "ownerOf", args: [0n] })
        .then(
          () => true,
          () => false,
        )
      const ids = await findExistingIds(client, chain, address, zeroExists ? 0 : 1, count)
      if (ids) {
        return {
          tokens: ids.map(id => ({ contract: address, tokenId: String(id) })),
          strategy: "sequential-supply",
          deploymentBlock: null,
          scannedToBlock: Number(head),
        }
      }
    }
  } catch {
    // Non-standard deployment or RPC without the historical methods needed
    // below: fall through to canonical mint-event discovery.
  }

  const deployment = await findContractDeploymentBlock(
    client,
    address,
    BigInt(network.deployBlock),
    head,
  )
  const initialChunk = BigInt(config.evm?.logChunkSize ?? Number(head - deployment + 1n))
  const logs = await getLogsAdaptive(
    (from, to) =>
      client.getLogs({
        address,
        event: genArtAbi[0],
        args: { from: zeroAddress },
        fromBlock: from,
        toBlock: to,
      }),
    deployment,
    head,
    initialChunk,
  )
  logs.sort((a, b) => {
    const block = Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n))
    if (block !== 0) return block
    return Number((a.logIndex ?? 0) - (b.logIndex ?? 0))
  })
  const tokens = new Map<string, { contract: string; tokenId: string }>()
  for (const log of logs) {
    if (log.args.tokenId === undefined) continue
    const tokenId = log.args.tokenId.toString()
    tokens.set(tokenId, { contract: address, tokenId })
  }
  return {
    tokens: [...tokens.values()],
    strategy: "mint-logs",
    deploymentBlock: Number(deployment),
    scannedToBlock: Number(head),
  }
}

/** Discover and hydrate every minted iteration of one EVM project via RPC. */
export async function getEvmProjectTokensViaRpc(
  chain: EvmChain,
  contract: string,
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<WhitehashToken[]> {
  return (await readEvmProjectTokens(chain, contract, config, onProgress)).tokens
}

/** As `getEvmProjectTokensViaRpc`, and names the tokens that exist but could not be read. */
export async function readEvmProjectTokens(
  chain: EvmChain,
  contract: string,
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<{ tokens: WhitehashToken[]; unread: { contract: string; tokenId: string }[] }> {
  onProgress?.({ chain, phase: "discover", message: "Discovering token identities from contract" })
  const discovered = await discoverEvmProjectTokenRefsViaRpc(chain, contract, config)
  onProgress?.({
    chain,
    phase: "metadata",
    message: `Found ${discovered.tokens.length} token(s); fetching metadata`,
    found: discovered.tokens.length,
  })
  const { buildEvmTokensRefreshingStale } = await import("./blockscout.js")
  const tokens = await buildEvmTokensRefreshingStale(
    chain,
    config,
    discovered.tokens.map(token => ({ ...token, metadata: null })),
    onProgress,
  )
  const existing = tokens.filter(token => token.metadataUri !== null)
  onProgress?.({ chain, phase: "done", message: "Done", found: existing.length })
  const unread = tokens
    .filter(token => token.metadataUri === null)
    .map(({ contract, tokenId }) => ({ contract, tokenId }))
  return { tokens: existing, unread }
}

/**
 * Enumerate owned tokens. Dispatches on `config.evm.ownershipSource`:
 * - "blockscout" (default): Blockscout indexer — fast, full history, falls
 *   back to the RPC scan if the instance is unreachable.
 * - "rpc": contract state over plain JSON-RPC, which any keyless public RPC
 *   serves. With `config.evm.maxBlock` set, a Transfer-log scan instead.
 */
export async function getEvmWalletTokens(
  address: string,
  chain: EvmChain,
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<WhitehashToken[]> {
  if (!isEvmAddress(address)) throw new Error(`Not an EVM address: ${address}`)
  const source = config.evm?.ownershipSource ?? "blockscout"
  if (source === "blockscout") {
    try {
      const { getEvmWalletTokensViaBlockscout } = await import("./blockscout.js")
      return await getEvmWalletTokensViaBlockscout(address, chain, config, onProgress)
    } catch (err) {
      onProgress?.({
        chain,
        phase: "discover",
        message: `Blockscout unavailable (${err instanceof Error ? err.message : err}); reading contracts over RPC instead`,
      })
    }
  }
  return getEvmWalletTokensViaRpc(address, chain, config, onProgress)
}

export async function getEvmWalletTokensViaRpc(
  address: string,
  chain: EvmChain,
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<WhitehashToken[]> {
  if (!isEvmAddress(address)) throw new Error(`Not an EVM address: ${address}`)
  const owner = getAddress(address)
  const client = makeClient(chain, config)
  // Only logs can answer for a past block without an archive node.
  const owned =
    config.evm?.maxBlock === undefined
      ? await findOwnedInState(owner, chain, config, client, onProgress)
      : await findOwnedInLogs(owner, chain, config, client, onProgress)

  onProgress?.({
    chain,
    phase: "metadata",
    message: `Owns ${owned.length} token(s); fetching metadata`,
    found: owned.length,
  })

  // Fetch metadata, falling back to contract state where it is unavailable.
  const { buildEvmTokensRefreshingStale } = await import("./blockscout.js")
  const tokens = await buildEvmTokensRefreshingStale(
    chain,
    config,
    owned.map(token => ({ ...token, metadata: null })),
    onProgress,
  )

  onProgress?.({ chain, phase: "done", message: "Done", found: tokens.length })
  return tokens
}

async function findOwnedInState(
  owner: Address,
  chain: EvmChain,
  config: ChainReaderConfig,
  client: PublicClient,
  onProgress?: ProgressCallback,
): Promise<OwnedToken[]> {
  onProgress?.({ chain, phase: "discover", message: "Reading collections from the factories" })
  const collections = withKnownCollections(
    await readFxhashCollections(client, chain),
    await readableCollections(client, chain, config.evm?.snapshot?.collections ?? []),
  )
  const total = collections.editions.length + collections.openForm.length
  onProgress?.({ chain, phase: "ownership", message: `Checking balances in ${total} collections` })
  return readOwnedTokens(client, chain, owner, collections)
}

async function findOwnedInLogs(
  owner: Address,
  chain: EvmChain,
  config: ChainReaderConfig,
  client: PublicClient,
  onProgress?: ProgressCallback,
): Promise<OwnedToken[]> {
  const network = EVM_NETWORKS[chain]

  // 1. Collection set: snapshot + incremental discovery for newer collections.
  onProgress?.({ chain, phase: "discover", message: "Loading collection set" })
  const snapshot = await loadSnapshot(chain, config)
  const collections = new Map<string, EvmSnapshotCollection>()
  if (snapshot) {
    for (const col of snapshot.collections) collections.set(getAddress(col.address), col)
  }
  const scanFrom = snapshot ? snapshot.lastScannedBlock + 1 : network.deployBlock
  const incremental = await discoverEvmCollections(chain, config, scanFrom, client)
  for (const col of incremental.collections) {
    collections.set(getAddress(col.address), col)
  }
  const addresses = [...collections.keys()] as Address[]
  if (addresses.length === 0) return []

  // 2. Ownership: Transfer logs where this address is the recipient, across all
  //    collections at once, from each collection's creation block.
  onProgress?.({
    chain,
    phase: "ownership",
    message: `Scanning ${addresses.length} collections for transfers`,
  })
  const chunk = BigInt(config.evm?.logChunkSize ?? DEFAULT_LOG_CHUNK)
  const head =
    config.evm?.maxBlock !== undefined ? BigInt(config.evm.maxBlock) : await client.getBlockNumber()
  const minCreated = Math.min(
    ...[...collections.values()].map(c => c.createdAtBlock || network.deployBlock),
  )
  // viem allows an address array; chunk the address list to stay under RPC caps.
  const receivedKeys = new Set<string>()
  for (const addrBatch of chunked(addresses, 1000)) {
    const logs = await getLogsAdaptive(
      (from, to) =>
        client.getLogs({
          address: addrBatch,
          event: genArtAbi[0],
          args: { to: owner },
          fromBlock: from,
          toBlock: to,
        }),
      BigInt(minCreated),
      head,
      chunk,
    )
    for (const log of logs) {
      const c = getAddress(log.address)
      const id = log.args.tokenId
      if (id === undefined) continue
      receivedKeys.add(`${c}:${id.toString()}`)
    }
  }

  // 3. Confirm current ownership with ownerOf (catches tokens later sent away
  //    and re-received tokens alike).
  const candidates = [...receivedKeys].map(k => {
    const [contract, tokenId] = k.split(":") as [string, string]
    return { contract: contract as Address, tokenId }
  })
  const owned: { contract: Address; tokenId: string }[] = []
  for (const batch of chunked(candidates, MULTICALL_BATCH)) {
    const results = await client.multicall({
      allowFailure: true,
      multicallAddress: network.multicall3,
      contracts: batch.map(c => ({
        address: c.contract,
        abi: genArtAbi,
        functionName: "ownerOf" as const,
        args: [BigInt(c.tokenId)],
      })),
    })
    results.forEach((r, i) => {
      if (r.status === "success" && getAddress(r.result as string) === owner) {
        owned.push(batch[i]!)
      }
    })
  }
  return owned
}

/** Read tokenURI for a batch of tokens via multicall. Order-preserving. */
export async function readTokenUris(
  chain: EvmChain,
  config: ChainReaderConfig,
  items: { contract: string; tokenId: string }[],
): Promise<(string | null)[]> {
  if (items.length === 0) return []
  const network = EVM_NETWORKS[chain]
  const client = makeClient(chain, config)
  const out: (string | null)[] = []
  for (const batch of chunked(items, MULTICALL_BATCH)) {
    const results = await client.multicall({
      allowFailure: true,
      batchSize: 0,
      multicallAddress: network.multicall3,
      contracts: batch.map(c => ({
        address: getAddress(c.contract),
        abi: genArtAbi,
        functionName: "tokenURI" as const,
        args: [BigInt(c.tokenId)],
      })),
    })
    for (const r of results) {
      out.push(r.status === "success" ? (r.result as string) : null)
    }
  }
  return out
}

const ipfsRoot = (uri: string): string | undefined => /^ipfs:\/\/([^/?#]+)/.exec(uri)?.[1]

/** What related metadata reads learned about each IPFS folder. */
export type FolderHistory = Map<string, { served: boolean; timeouts: number }>

/**
 * Timeouts in a row before the rest of a folder is skipped. One can be a slow
 * file. A folder that served files gets more, but not an unlimited wait.
 */
const MAX_TIMEOUTS = { neverServed: 2, served: 16 }

/**
 * Read a metadata document, or null when it is unavailable. Share one `folders`
 * map across related reads to stop waiting for IPFS folders that are gone.
 */
export async function fetchEvmMetadata(
  metadataUri: string | null,
  config: ChainReaderConfig,
  folders?: FolderHistory,
): Promise<Record<string, unknown> | null> {
  if (!metadataUri) return null
  const root = ipfsRoot(metadataUri)
  const known = root ? folders?.get(root) : undefined
  const limit = known?.served ? MAX_TIMEOUTS.served : MAX_TIMEOUTS.neverServed
  if (known && known.timeouts >= limit) return null
  const record = (served: boolean): void => {
    if (!root || !folders) return
    const folder = folders.get(root) ?? { served: false, timeouts: 0 }
    folder.served ||= served
    folder.timeouts = served ? 0 : folder.timeouts + 1
    folders.set(root, folder)
  }
  const signal = AbortSignal.timeout(METADATA_TIMEOUT_MS)
  try {
    // data:application/json;base64,... — decode inline
    if (metadataUri.startsWith("data:")) {
      const comma = metadataUri.indexOf(",")
      const meta = metadataUri.slice(0, comma)
      const payload = metadataUri.slice(comma + 1)
      const json = meta.includes("base64")
        ? new TextDecoder().decode(Uint8Array.from(atob(payload), ch => ch.charCodeAt(0)))
        : decodeURIComponent(payload)
      return JSON.parse(json) as Record<string, unknown>
    }
    const { fetchWithGatewayFallback } = await import("@whitehash/resolve")
    const res = await fetchWithGatewayFallback(metadataUri, config.resolver, { signal })
    record(true)
    return (await res.json()) as Record<string, unknown>
  } catch {
    if (signal.aborted) record(false)
    return null
  }
}

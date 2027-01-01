import { readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  createWhitehashClient,
  readProjectTokens,
  type ChainId,
  type WhitehashToken,
} from "@whitehash/chain-reader"
import { isChainId, isEvmChain } from "@whitehash/core"
import { DEFAULT_IPFS_GATEWAYS } from "@whitehash/resolve"
import { readProjectRef } from "./project-ref.js"
import {
  type ArchivedTokenProvenance,
  type ArchiveManifest,
  type ArchiveVerification,
  verifyArchive,
} from "./verify.js"
import { writeArchive } from "./write-archive.js"

export interface ArchiveOptions {
  addresses: string[]
  chains?: ChainId[]
  outDir: string
  limit?: number
  gateways?: string[]
  fetch?: typeof globalThis.fetch
  onProgress?: (message: string) => void
}

export interface ArchiveTokenOptions {
  chain: ChainId
  contract: string
  tokenId: string
  outDir: string
  gateways?: string[]
  fetch?: typeof globalThis.fetch
  onProgress?: (message: string) => void
}

export interface ArchiveProjectOptions {
  /** A project ID such as `v2:13944` or an EVM contract, or a serialized project ref. */
  project: string
  /** Required unless `project` is a serialized ref. */
  chain?: ChainId
  outDir: string
  limit?: number
  gateways?: string[]
  fetch?: typeof globalThis.fetch
  onProgress?: (message: string) => void
}

export type OnchainVerificationStatus = "match" | "mismatch" | "unavailable" | "unverifiable"

export interface OnchainFieldCheck {
  field:
    | "chain"
    | "contract"
    | "tokenId"
    | "iterationHash"
    | "artifactUri"
    | "generatorUri"
    | "metadataUri"
    | "assigned"
  status: "match" | "mismatch"
  archived: string | boolean | null
  current: string | boolean | null
}

export interface OnchainTokenVerification {
  chain: ChainId
  contract: string
  tokenId: string
  status: OnchainVerificationStatus
  checks: OnchainFieldCheck[]
  observedAt: string | null
  message: string
}

export interface OnchainArchiveVerification {
  status: OnchainVerificationStatus
  offline: ArchiveVerification
  scope: "current"
  historical: "unavailable"
  ownership: "not-checked"
  trust: string
  tokens: OnchainTokenVerification[]
}

export interface OnchainTokenReader {
  getToken(input: {
    chain: ChainId
    contract: string
    tokenId: string
  }): Promise<WhitehashToken | null>
}

export interface VerifyArchiveOnchainOptions {
  /** Inject a configured Whitehash client or deterministic test reader. */
  client?: OnchainTokenReader
  /** IPFS gateways for the default client. Ignored when `client` is given. */
  gateways?: string[]
}

const ONCHAIN_FIELDS = [
  "iterationHash",
  "artifactUri",
  "generatorUri",
  "metadataUri",
  "assigned",
] as const

function sameIdentity(archived: string, current: string) {
  return archived === current
}

function overallOnchainStatus(tokens: OnchainTokenVerification[]): OnchainVerificationStatus {
  for (const status of ["mismatch", "unavailable", "unverifiable"] as const) {
    if (tokens.some(token => token.status === status)) return status
  }
  return "match"
}

function hasValidProvenance(value: ArchivedTokenProvenance): boolean {
  const state = value.state
  const nullableString = (item: unknown) => item === null || typeof item === "string"
  return (
    value.format === 1 &&
    typeof value.observedAt === "string" &&
    Boolean(state) &&
    nullableString(state.iterationHash) &&
    nullableString(state.artifactUri) &&
    nullableString(state.generatorUri) &&
    nullableString(state.metadataUri) &&
    typeof state.assigned === "boolean"
  )
}

/**
 * Re-run offline verification, then compare recorded token state with a fresh
 * current read through public chain infrastructure.
 *
 * This does not prove ownership, provider consensus, signatures, or historical
 * state at the archive's wall-clock creation time.
 */
export async function verifyArchiveOnchain(
  root: string,
  options: VerifyArchiveOnchainOptions = {},
): Promise<OnchainArchiveVerification> {
  const offline = await verifyArchive(root)
  const manifest = JSON.parse(
    await readFile(join(root, "manifest.json"), "utf8"),
  ) as ArchiveManifest
  const client =
    options.client ??
    createWhitehashClient({
      resolver: { ipfsGateways: options.gateways ?? [...DEFAULT_IPFS_GATEWAYS], onchfs: null },
    })
  const tokens: OnchainTokenVerification[] = []
  for (const archived of manifest.tokens) {
    if (!isChainId(archived.chain) || !archived.contract || !archived.tokenId) {
      throw new Error(
        `Archive token has invalid onchain identity: ${String(archived.chain)}/${archived.contract}/${archived.tokenId}`,
      )
    }
    if (archived.provenance && !hasValidProvenance(archived.provenance)) {
      throw new Error(
        `Archive token has invalid provenance: ${archived.chain}/${archived.contract}/${archived.tokenId}`,
      )
    }
    let current: WhitehashToken | null
    try {
      current = await client.getToken({
        chain: archived.chain,
        contract: archived.contract,
        tokenId: archived.tokenId,
      })
    } catch (cause) {
      tokens.push({
        chain: archived.chain,
        contract: archived.contract,
        tokenId: archived.tokenId,
        status: "unavailable",
        checks: [],
        observedAt: archived.provenance?.observedAt ?? null,
        message: `Provider read unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      })
      continue
    }
    if (!current) {
      tokens.push({
        chain: archived.chain,
        contract: archived.contract,
        tokenId: archived.tokenId,
        status: "mismatch",
        checks: [],
        observedAt: archived.provenance?.observedAt ?? null,
        message: "The recorded token was not found in the current provider view.",
      })
      continue
    }
    // Contract recovery is a complete reading of the render state, but only when
    // the contract also names the generator code.
    const recovered = current.recoveredFrom === "contract" && current.artifactUri !== null
    if (isEvmChain(archived.chain) && current.raw === null && !recovered) {
      tokens.push({
        chain: archived.chain,
        contract: archived.contract,
        tokenId: archived.tokenId,
        status: "unavailable",
        checks: [],
        observedAt: archived.provenance?.observedAt ?? null,
        message:
          current.metadataUri === null
            ? "The EVM tokenURI/current metadata read did not establish token state."
            : `The current metadata reference was observed, but its content was unavailable: ${current.metadataUri}`,
      })
      continue
    }
    const contractMatches = isEvmChain(archived.chain)
      ? archived.contract.toLowerCase() === current.contract.toLowerCase()
      : archived.contract === current.contract
    const checks: OnchainFieldCheck[] = [
      {
        field: "chain",
        status: sameIdentity(archived.chain, current.chain) ? "match" : "mismatch",
        archived: archived.chain,
        current: current.chain,
      },
      {
        field: "contract",
        status: contractMatches ? "match" : "mismatch",
        archived: archived.contract,
        current: current.contract,
      },
      {
        field: "tokenId",
        status: sameIdentity(archived.tokenId, current.tokenId) ? "match" : "mismatch",
        archived: archived.tokenId,
        current: current.tokenId,
      },
    ]
    if (!archived.provenance) {
      tokens.push({
        chain: archived.chain,
        contract: archived.contract,
        tokenId: archived.tokenId,
        status: checks.some(check => check.status === "mismatch") ? "mismatch" : "unverifiable",
        checks,
        observedAt: null,
        message:
          "Current token identity exists, but this legacy archive has no recorded normalized state to compare.",
      })
      continue
    }
    for (const field of ONCHAIN_FIELDS) {
      const archivedValue = archived.provenance.state[field]
      const currentValue = current[field]
      checks.push({
        field,
        status: archivedValue === currentValue ? "match" : "mismatch",
        archived: archivedValue,
        current: currentValue,
      })
    }
    const mismatch = checks.some(check => check.status === "mismatch")
    tokens.push({
      chain: archived.chain,
      contract: archived.contract,
      tokenId: archived.tokenId,
      status: mismatch ? "mismatch" : "match",
      checks,
      observedAt: archived.provenance.observedAt,
      message: mismatch
        ? "Current provider-observed state differs from the archived snapshot."
        : "Current provider-observed identity and recorded state match the archived snapshot.",
    })
  }
  return {
    status: overallOnchainStatus(tokens),
    offline,
    scope: "current",
    historical: "unavailable",
    ownership: "not-checked",
    trust:
      "Results are current observations from configured RPC/indexer and content providers, not signed proofs or provider consensus.",
    tokens,
  }
}

/**
 * Preserve the artwork owned by one or more addresses. Artworks that cannot be
 * saved are skipped and listed under `incomplete` in the manifest; rejects when
 * none could be saved. Running it again on the same folder continues from there.
 */
export async function archiveWallets(options: ArchiveOptions): Promise<ArchiveManifest> {
  const fetcher = options.fetch ?? globalThis.fetch
  const gateways = options.gateways ?? [...DEFAULT_IPFS_GATEWAYS]
  const client = createWhitehashClient({
    resolver: { ipfsGateways: gateways, onchfs: null },
  })
  const discovered = new Map<string, WhitehashToken>()
  const failures: string[] = []
  const unreadChains = new Set<string>()
  for (const address of options.addresses) {
    options.onProgress?.(`Reading ${address}`)
    const tokens = await client.getWalletTokens(address, {
      chains: options.chains,
      onProgress: event => {
        if (event.error) {
          failures.push(`${address} on ${event.chain}: ${event.error}`)
          unreadChains.add(event.chain)
        }
        options.onProgress?.(`  ${event.chain}: ${event.message}`)
      },
    })
    for (const token of tokens)
      discovered.set(`${token.chain}/${token.contract}/${token.tokenId}`, token)
  }
  const selected = [...discovered.values()].slice(0, options.limit)
  const incomplete = `Some chains could not be read, so tokens may be missing:\n${failures.join("\n")}`
  if (selected.length === 0) {
    throw new Error(failures.length > 0 ? incomplete : "No supported artwork tokens found")
  }
  const manifest = await writeArchive({
    tokens: selected,
    found: discovered.size,
    warnings: failures.map(failure => `Not everything could be read for ${failure}`),
    unreadChains,
    addresses: options.addresses,
    outDir: options.outDir,
    gateways,
    fetcher,
    fetchUri: client.fetchUri,
    onProgress: options.onProgress,
  })
  return manifest
}

/**
 * Preserve every iteration of a project. Iterations that use the same generator
 * code share one copy of it. Skips and resumes like `archiveWallets`.
 */
export async function archiveProject(options: ArchiveProjectOptions): Promise<ArchiveManifest> {
  const ref = readProjectRef(options.project, options.chain)
  const gateways = options.gateways ?? [...DEFAULT_IPFS_GATEWAYS]
  const client = createWhitehashClient({
    resolver: { ipfsGateways: gateways, onchfs: null },
  })
  const warnings: string[] = []
  const project = await readProjectTokens(ref, client.config, event => {
    if (event.error) warnings.push(event.error)
    options.onProgress?.(`  ${event.message}`)
  })
  const found = project.tokens.length + project.unread.length
  const minted = Math.max(project.minted ?? 0, found)
  if (minted > found) {
    warnings.push(`${minted - found} of ${minted} minted iterations could not be found`)
  }
  if (found === 0) throw new Error(`No iterations found for ${ref.chain}/${ref.id}`)
  const limited = options.limit !== undefined && options.limit < project.tokens.length
  return writeArchive({
    tokens: project.tokens.slice(0, options.limit),
    found: limited ? found : project.tokens.length,
    skipped: (limited ? [] : project.unread).map(token => ({
      chain: ref.chain,
      ...token,
      name: null,
      kind: "failed",
      reason: "it exists on chain, but its details could not be read",
    })),
    warnings,
    addresses: [],
    project: { chain: ref.chain, id: ref.id, name: project.name, minted: project.minted },
    outDir: options.outDir,
    gateways,
    fetcher: options.fetch ?? globalThis.fetch,
    fetchUri: client.fetchUri,
    onProgress: options.onProgress,
  })
}

/** Read exactly one normalized token and preserve it as a verified offline archive. */
export async function archiveToken(options: ArchiveTokenOptions): Promise<ArchiveManifest> {
  const gateways = options.gateways ?? [...DEFAULT_IPFS_GATEWAYS]
  const client = createWhitehashClient({
    resolver: { ipfsGateways: gateways, onchfs: null },
  })
  const token = await client.getToken({
    chain: options.chain,
    contract: options.contract,
    tokenId: options.tokenId,
  })
  if (!token) {
    throw new Error(`No supported token found for ${options.contract} #${options.tokenId}`)
  }
  return writeArchive({
    tokens: [token],
    found: 1,
    addresses: [],
    outDir: options.outDir,
    gateways,
    fetcher: options.fetch ?? globalThis.fetch,
    fetchUri: client.fetchUri,
    onProgress: options.onProgress,
  })
}

export {
  type ArchivedToken,
  type ArchivedTokenProvenance,
  type ArchivedTokenState,
  type ArchiveManifest,
  type ArchiveVerification,
  verifyArchive,
} from "./verify.js"
export type { ArchiveGaps, SkipKind, SkippedToken } from "./report.js"
export { resolveFxhashHostedTokenUrl } from "./fxhash-resolver.js"
export type {
  FxhashHostedResolverOptions,
  ResolvedFxhashToken,
} from "./fxhash-resolver.js"

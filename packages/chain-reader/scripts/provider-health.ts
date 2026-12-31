/**
 * Probes for every public provider whitehash uses by default, plus a few real
 * tokens read end to end. Each probe asserts on content, because a retired host
 * can keep answering HTTP 200.
 */
import { CHAIN_DEFINITIONS, isEvmChain } from "@whitehash/core"
import { DEFAULT_IPFS_GATEWAYS, resolveUri } from "@whitehash/resolve"
import { createPublicClient, getAddress, http } from "viem"
import { blockscoutBaseUrl } from "../src/blockscout.js"
import { createWhitehashClient } from "../src/client.js"
import { defaultChainReaderConfig } from "../src/config.js"
import { EVM_NETWORKS, TEZOS_NETWORKS } from "../src/networks.js"
import { makeEvmPublicClient } from "../src/evm.js"
import { listEvmOnchfsFiles } from "../src/onchfs.js"
import { readFxhashCollections, readOwnedTokens } from "../src/ownership.js"
import type { ChainId, ChainReaderConfig, EvmSnapshot } from "../src/types.js"
import {
  assertServesHistory,
  describeError,
  type EvmChain,
  HISTORY_RPCS,
  historyClient,
} from "./snapshot.js"

export interface Probe {
  /** Stable identity used to tell a new outage from a known one. */
  id: string
  /** What the reader should look at: a hostname, or a token name. */
  subject: string
  role: string
  run: () => Promise<void>
}

export interface ProbeResult {
  id: string
  subject: string
  role: string
  /** `unknown`: the provider refuses automated clients, so nothing was learned. */
  status: "ok" | "failed" | "unknown"
  detail: string
}

/** Thrown when a provider is up but will not answer a non-browser client. */
export class BotChallengeError extends Error {}

/** Tezos Ghostnet was switched off; its default hosts no longer resolve. */
const RETIRED_CHAINS: readonly ChainId[] = ["tezos:ghostnet"]
const TEZOS_MAINNET_ID = "NetXdQprcVkpaWU"
const REQUEST_TIMEOUT_MS = 20_000
/** Stands in for a deployed app, so that CORS is exercised. */
const APP_ORIGIN = "https://app.example"

interface KnownToken {
  name: string
  chain: ChainId
  contract: string
  tokenId: string
}

const READING_A_BOOK = {
  name: "Reading a book #1",
  chain: "tezos:mainnet",
  contract: "KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE",
  tokenId: "14840",
  artifactUri: "ipfs://Qmf7gmvgm4A9tKRNCePq4yghxU3VmusV2Cgc5Vqkdvpc8M",
  displayUri: "ipfs://QmYHgcyVhzVEKmUfjMsSJDuBbijBcEdFXCGKsZApLRmwrj",
} as const

const KNOWN_EVM_TOKENS = {
  "eip155:1": {
    name: "Blokkendoos #1",
    chain: "eip155:1",
    contract: "0x76e27D6C7B8324fD42Fe21D63DA5195551dc1cc4",
    tokenId: "1",
  },
  "eip155:8453": {
    name: "DOM2 #2953",
    chain: "eip155:8453",
    contract: "0x50c04A6B066d659Fe2F66F6388Cf8dD394036632",
    tokenId: "2953",
  },
} as const satisfies Record<string, KnownToken>

const KNOWN_TOKENS: readonly KnownToken[] = [
  READING_A_BOOK,
  KNOWN_EVM_TOKENS["eip155:1"],
  KNOWN_EVM_TOKENS["eip155:8453"],
  {
    name: "In the Folds #1",
    chain: "eip155:8453",
    contract: "0xFe38C07C5EF421B301Ba07fC4C03041C848af09e",
    tokenId: "1",
  },
]

/** Base addresses that hold a fixed-edition and an open form token. */
const KNOWN_BASE_HOLDERS = {
  editions: "0x2cE8641036F22627402bD4B1B7D1Ed8A8499B205",
  openForm: "0x45011F333d79Fc1f3595d47917513b555f6586ef",
} as const

export async function request(url: string): Promise<Response> {
  const response = await fetch(url, {
    headers: { origin: APP_ORIGIN },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (response.status === 403 && response.headers.get("cf-mitigated") === "challenge") {
    throw new BotChallengeError("answers automated clients with a browser challenge")
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response
}

/** True when a CSP would stop inline or same-origin artwork scripts. */
export function cspBlocksScripts(csp: string | null): boolean {
  if (!csp) return false
  // Several policies may be joined by commas; every one of them applies.
  return csp.split(",").some(policy => {
    const directives = new Map(
      policy.split(";").map(part => {
        const [name = "", ...values] = part.trim().toLowerCase().split(/\s+/)
        return [name, values] as const
      }),
    )
    const sandbox = directives.get("sandbox")
    if (sandbox && !sandbox.includes("allow-scripts")) return true
    const scripts = directives.get("script-src") ?? directives.get("default-src")
    return scripts !== undefined && !scripts.includes("'unsafe-inline'")
  })
}

function assertCors(response: Response): void {
  const allowed = response.headers.get("access-control-allow-origin")
  if (allowed !== "*" && allowed !== APP_ORIGIN) {
    throw new Error("browsers are blocked: no CORS header for other sites")
  }
}

async function probeGateway(gateway: string): Promise<void> {
  const resolver = { ipfsGateways: [gateway], onchfs: null }
  const artwork = await request(resolveUri(READING_A_BOOK.artifactUri, resolver)!)
  assertCors(artwork)
  if (cspBlocksScripts(artwork.headers.get("content-security-policy"))) {
    throw new Error("serves artwork with a policy that blocks its scripts")
  }
  if (!/<script/i.test(await artwork.text())) throw new Error("did not return the artwork HTML")
  const image = await request(resolveUri(READING_A_BOOK.displayUri, resolver)!)
  await image.body?.cancel()
  if (!image.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("did not return the preview image")
  }
}

async function probeTzkt(baseUrl: string): Promise<void> {
  const { contract, tokenId, name } = READING_A_BOOK
  const response = await request(
    `${baseUrl}/v1/tokens?contract=${contract}&tokenId=${tokenId}&select=metadata`,
  )
  assertCors(response)
  const [metadata] = (await response.json()) as { name?: string }[]
  if (metadata?.name !== name) throw new Error(`did not return the token "${name}"`)
}

async function probeTezosRpc(url: string): Promise<void> {
  const response = await request(`${url}/chains/main/chain_id`)
  assertCors(response)
  if ((await response.json()) !== TEZOS_MAINNET_ID) throw new Error("serves a different network")
}

/** Read one token's contract state and its complete generator listing. */
async function assertEvmTokenReads(token: KnownToken, config: ChainReaderConfig): Promise<void> {
  const found = await createWhitehashClient(config).getToken({ ...token, chain: token.chain })
  if (found?.name !== token.name) throw new Error(`could not read "${token.name}"`)
  const root = /^onchfs:\/\/([0-9a-f]{64})/.exec(found.artifactUri ?? "")?.[1]
  if (!root) throw new Error(`no artwork location for "${token.name}"`)
  const files = await listEvmOnchfsFiles(token.chain as EvmChain, root, config)
  if (!files.includes("index.html")) throw new Error(`artwork files of "${token.name}" are missing`)
}

async function probeEvmRpc(chain: EvmChain, url: string): Promise<void> {
  const network = EVM_NETWORKS[chain]
  const client = createPublicClient({ transport: http(url, { retryCount: 1 }) })
  if ((await client.getChainId()) !== network.numericChainId) {
    throw new Error("serves a different network")
  }
  // Reading a contract, not just the chain id, catches providers that limit calls.
  const code = await client.getCode({ address: network.issuerFactory })
  if (!code || code === "0x") throw new Error("does not return contract code")
  if (chain in KNOWN_EVM_TOKENS) {
    // No gateways: this must exercise the RPC alone.
    await assertEvmTokenReads(KNOWN_EVM_TOKENS[chain as keyof typeof KNOWN_EVM_TOKENS], {
      resolver: { ipfsGateways: [], onchfs: null },
      evm: { rpcs: { [chain]: [url] } },
    })
  }
}

async function probeBlockscout(chain: EvmChain): Promise<void> {
  const base = blockscoutBaseUrl(chain, defaultChainReaderConfig())
  const response = await request(
    `${base}/api/v2/addresses/${EVM_NETWORKS[chain].issuerFactory}/logs`,
  )
  const page = (await response.json()) as { items?: unknown[] }
  if (!page.items?.length) throw new Error("returned no factory logs")
}

async function probeToken(token: KnownToken): Promise<void> {
  const config = defaultChainReaderConfig()
  if (isEvmChain(token.chain)) return assertEvmTokenReads(token, config)
  const client = createWhitehashClient(config)
  const found = await client.getToken(token)
  if (found?.name !== token.name) throw new Error(`could not read "${token.name}"`)
  if (!found.artifactUri) throw new Error("no artwork location")
  const artwork = await client.fetchUri(found.artifactUri, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2),
  })
  if (!/<script/i.test(await artwork.text())) throw new Error("artwork HTML is missing")
}

/** List holdings the way Node clients do, where Blockscout refuses to answer. */
async function probeBaseWallets(): Promise<void> {
  const chain = "eip155:8453"
  const client = makeEvmPublicClient(chain, defaultChainReaderConfig())
  const collections = await readFxhashCollections(client, chain)
  for (const kind of ["editions", "openForm"] as const) {
    const only = { editions: [], openForm: [], [kind]: collections[kind] }
    const owned = await readOwnedTokens(client, chain, getAddress(KNOWN_BASE_HOLDERS[kind]), only)
    if (owned.length === 0)
      throw new Error(`found no ${kind} tokens in ${KNOWN_BASE_HOLDERS[kind]}`)
  }
}

export function createProbes(snapshots: Record<EvmChain, EvmSnapshot>): Probe[] {
  const probes: Probe[] = []
  const add = (kind: string, url: string, role: string, run: Probe["run"]) => {
    const { host, pathname } = new URL(url)
    const subject = `${host}${pathname.replace(/\/$/, "")}`
    probes.push({ id: `${kind}:${subject}`, subject, role, run })
  }

  for (const gateway of DEFAULT_IPFS_GATEWAYS) {
    add("ipfs", gateway, "IPFS gateway", () => probeGateway(gateway))
  }
  for (const chain of CHAIN_DEFINITIONS) {
    if (RETIRED_CHAINS.includes(chain.id)) continue
    if (!isEvmChain(chain.id)) {
      const { defaultTzktBaseUrl } = TEZOS_NETWORKS[chain.id]
      add("tzkt", defaultTzktBaseUrl, `${chain.label} indexer`, () => probeTzkt(defaultTzktBaseUrl))
      for (const url of chain.defaultRpcs) {
        add("rpc", url, `${chain.label} RPC`, () => probeTezosRpc(url))
      }
      continue
    }
    const id = chain.id
    for (const url of chain.defaultRpcs) {
      add("rpc", url, `${chain.label} RPC`, () => probeEvmRpc(id, url))
    }
    add(
      "blockscout",
      blockscoutBaseUrl(id, defaultChainReaderConfig()),
      `${chain.label} indexer`,
      () => probeBlockscout(id),
    )
    add("history", HISTORY_RPCS[id].url, `${chain.label} history for the snapshot job`, () => {
      const known = snapshots[id].collections.at(-1)
      if (!known) throw new Error("the committed snapshot is empty")
      return assertServesHistory(historyClient(id), id, known)
    })
  }
  for (const token of KNOWN_TOKENS) {
    probes.push({
      id: `token:${token.name}`,
      subject: token.name,
      role: "Real token, read end to end with the defaults",
      run: () => probeToken(token),
    })
  }
  probes.push({
    id: "wallet:base",
    subject: "Base wallets",
    role: "Real holdings, listed with the default RPCs",
    run: probeBaseWallets,
  })
  return probes
}

/** Run a probe, retrying so that a brief blip is not reported. */
export async function runProbe(probe: Probe, retryDelaysMs: number[]): Promise<ProbeResult> {
  const { id, subject, role } = probe
  for (let attempt = 0; ; attempt++) {
    try {
      await probe.run()
      return { id, subject, role, status: "ok", detail: "" }
    } catch (error) {
      const detail = describeError(error)
      if (error instanceof BotChallengeError)
        return { id, subject, role, status: "unknown", detail }
      const delay = retryDelaysMs[attempt]
      if (delay === undefined) return { id, subject, role, status: "failed", detail }
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
}

/** Identifies an outage by its set of failing probes, regardless of order. */
export function failureKey(results: readonly ProbeResult[]): string {
  return results
    .filter(result => result.status === "failed")
    .map(result => result.id)
    .sort()
    .join(",")
}

/** Provider responses are untrusted: keep them from adding markup or mentions. */
function inlineCode(text: string): string {
  const safe = text
    .replace(/[`|\\]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200)
  return safe ? `\`${safe}\`` : ""
}

export function renderReport(results: readonly ProbeResult[]): string {
  const table = (rows: readonly ProbeResult[]) => [
    "| What | Used as | Result |",
    "| --- | --- | --- |",
    ...rows.map(row => `| ${inlineCode(row.subject)} | ${row.role} | ${inlineCode(row.detail)} |`),
  ]
  const failed = results.filter(result => result.status === "failed")
  const unknown = results.filter(result => result.status === "unknown")
  const passed = results.length - failed.length - unknown.length
  const lines = [`${failed.length} failed, ${passed} passed, ${unknown.length} not checkable.`]
  if (failed.length > 0) lines.push("", "### Failing", "", ...table(failed))
  if (unknown.length > 0) {
    lines.push("", "### Not checkable from automation", "", ...table(unknown))
  }
  return `${lines.join("\n")}\n`
}

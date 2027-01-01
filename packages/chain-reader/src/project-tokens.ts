/**
 * Every iteration of one project, and by name the ones that could not be read.
 *
 * Paged listings are made for browsing: on Tezos they match TzKT's copy of the
 * token name, which is missing or out of date for a few iterations of many
 * projects. A reader that needs the whole project has to ask the contracts.
 */
import { getTezosProject, listTezosProjectTokens, type WhitehashProject } from "./browse.js"
import { readEvmProjectTokens } from "./evm.js"
import { isEvmChain, isTezosChain, TEZOS_NETWORKS } from "./networks.js"
import { type ProjectInput, projectRef } from "./refs.js"
import { tzktBaseUrl, tzktFetch } from "./tezos.js"
import { getToken } from "./token.js"
import type { ChainId, ChainReaderConfig, ProgressCallback, WhitehashToken } from "./types.js"

type TezosChain = Extract<ChainId, `tezos:${string}`>

const LISTING_PAGE = 1_000
const IDS_PER_PAGE = 10_000

export interface UnreadToken {
  contract: string
  tokenId: string
}

export interface ProjectTokens {
  name: string | null
  /** Minted iterations according to the project's contract, when it says. */
  minted: number | null
  tokens: WhitehashToken[]
  /** Iterations that exist on chain but could not be read. */
  unread: UnreadToken[]
}

/** Token ids a gentk contract assigns to an issuer id. Issuer versions can share ids. */
async function tezosTokenIds(
  chain: TezosChain,
  contract: string,
  issuerId: string,
  config: ChainReaderConfig,
): Promise<string[]> {
  const ids: string[] = []
  for (let offset = 0; ; offset += IDS_PER_PAGE) {
    const page = await tzktFetch<string[]>(
      `${tzktBaseUrl(chain, config)}/v1/contracts/${contract}/bigmaps/token_data/keys` +
        `?value.issuer_id=${encodeURIComponent(issuerId)}&select=key&sort.asc=id` +
        `&limit=${IDS_PER_PAGE}&offset=${offset}`,
    )
    ids.push(...page)
    if (page.length < IDS_PER_PAGE) return ids
  }
}

async function readTezosProjectTokens(
  chain: TezosChain,
  project: WhitehashProject,
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<ProjectTokens> {
  const { name, minted } = project
  if (!name) {
    throw new Error(
      `The metadata of project ${project.id} could not be read, and its iterations are found by name`,
    )
  }
  const listed: WhitehashToken[] = []
  let cursor: string | null = null
  do {
    const page = await listTezosProjectTokens(chain, name, config, { cursor, limit: LISTING_PAGE })
    listed.push(...page.tokens)
    cursor = page.cursor
    onProgress?.({
      chain,
      phase: "discover",
      message: `Listed ${listed.length}${minted === null ? "" : ` of ${minted}`} iterations`,
      found: listed.length,
    })
  } while (cursor !== null)

  // The contracts know which iterations exist, and tell apart projects that
  // share a name.
  const issuerId = project.id.split(":")[1]!
  const tokens: WhitehashToken[] = []
  const missing: UnreadToken[] = []
  const shared: boolean[] = []
  for (const contract of TEZOS_NETWORKS[chain].gentkContracts) {
    const ids = await tezosTokenIds(chain, contract, issuerId, config)
    const byId = new Map(
      listed.filter(token => token.contract === contract).map(token => [token.tokenId, token]),
    )
    // Issuer versions number their projects separately, so without a token of
    // the right name these ids belong to another version's project.
    const own = ids.filter(id => byId.has(id))
    if (own.length === 0) continue
    tokens.push(...own.map(id => byId.get(id)!))
    const rest = ids.filter(id => !byId.has(id)).map(tokenId => ({ contract, tokenId }))
    missing.push(...rest)
    shared.push(...rest.map(() => minted !== null && ids.length > minted))
  }

  const unread: UnreadToken[] = []
  if (missing.length > 0) {
    onProgress?.({
      chain,
      phase: "metadata",
      message: `Reading ${missing.length} iteration(s) the index does not list`,
    })
  }
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(config.concurrency ?? 8, missing.length) }, async () => {
      while (next < missing.length) {
        const index = next++
        const ref = missing[index]!
        const token = await getToken({ type: "token", chain, ...ref }, config).catch(() => null)
        // Ids shared with another version's project only count by name.
        if (token?.assigned) {
          if (!shared[index] || token.name?.startsWith(`${name} #`)) tokens.push(token)
        } else if (!shared[index]) {
          if (token) tokens.push(token)
          else unread.push(ref)
        }
      }
    }),
  )
  tokens.sort((a, b) => Number(BigInt(a.tokenId) - BigInt(b.tokenId)))
  onProgress?.({ chain, phase: "done", message: "Done", found: tokens.length })
  return { name, minted, tokens, unread }
}

/**
 * Read every iteration of a project directly from the contracts and TzKT,
 * without Blockscout. Rejects when the project cannot be found or listed.
 */
export async function readProjectTokens(
  input: ProjectInput,
  config: ChainReaderConfig,
  onProgress?: ProgressCallback,
): Promise<ProjectTokens> {
  const { chain, id } = projectRef(input)
  if (isTezosChain(chain)) {
    const project = await getTezosProject(chain, id, config)
    if (!project) throw new Error(`Project not found: ${chain}/${id}`)
    return readTezosProjectTokens(chain, project, config, onProgress)
  }
  if (!isEvmChain(chain)) throw new Error(`Unsupported chain: ${chain}`)
  const { tokens, unread } = await readEvmProjectTokens(chain, id, config, onProgress)
  const named = tokens.find(token => token.assigned && token.name)?.name
  return {
    name: named?.replace(/\s+#\d+\s*$/u, "") ?? null,
    minted: tokens.length + unread.length,
    tokens,
    unread,
  }
}

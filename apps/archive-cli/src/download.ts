import { gunzipSync } from "node:zlib"
import { dirname, join, sep } from "node:path"
import onchfs from "onchfs"
import { listEvmOnchfsFiles, type ChainId, type WhitehashToken } from "@whitehash/chain-reader"
import { chainSlug, isEvmChain, type OnchfsResponse } from "@whitehash/core"
import { ONCHFS_WORKER_NETWORKS } from "@whitehash/onchfs-sw"
import {
  type Blocks,
  blockKey,
  cidText,
  directoryLinks,
  type ExtractedCar,
  extractBlocks,
  MissingBlockError,
  parseCar,
  rawBlock,
  safeFilePath,
} from "./car.js"
import { ArchiveError } from "./report.js"

export type Fetcher = typeof globalThis.fetch
export type FetchUri = (
  uri: string,
  options: { chain: ChainId; signal?: AbortSignal },
) => Promise<Response>

/** Without new data for this long, a download has stalled. */
const IDLE_TIMEOUT_MS = 30_000
/** The same for a source that keeps failing. */
const PROBE_TIMEOUT_MS = 10_000
/** One read from the chain can take many requests, whose progress is not visible here. */
const CHAIN_TIMEOUT_MS = 5 * 60_000
/** A failure that took this long would add up over hundreds of artworks. */
const SLOW_FAILURE_MS = 5_000
/** When to pause, and how many requests a failing source is spared per test, at first and at most. */
const ARTWORK_PAUSE = { failures: 5, spared: 9, maxSpared: 9 }
/** Previews are optional, so spend less time on them. */
const PREVIEW_PAUSE = { failures: 3, spared: 9, maxSpared: 99 }
/** Why an artwork was skipped while its source was paused. */
export const NOT_TRIED = "not tried, because too many downloads had timed out"
const RETRY_DELAYS_MS = [2_000, 8_000, 20_000]

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
const isThrottled = (cause: unknown) => /HTTP (?:429|503)\b/.test(errorText(cause))

/** Reject when `read` shows no sign of progress for `idleMs`. */
async function withIdleTimeout<T>(
  idleMs: number,
  read: (signal: AbortSignal, alive: () => void) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const stalled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason))
  })
  const alive = () => {
    clearTimeout(timer)
    timer = setTimeout(
      () => controller.abort(new Error(`no data for ${idleMs / 1000} seconds`)),
      idleMs,
    )
  }
  alive()
  try {
    return await Promise.race([read(controller.signal, alive), stalled])
  } finally {
    clearTimeout(timer)
  }
}

async function readBody(response: Response, alive: () => void): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer())
  const chunks: Uint8Array[] = []
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return new Uint8Array(Buffer.concat(chunks))
    alive()
    chunks.push(value)
  }
}

/** Retry while a public gateway asks to slow down. */
export async function retryThrottled<T>(
  read: () => Promise<T>,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<T> {
  for (const delay of delays) {
    try {
      return await read()
    } catch (cause) {
      if (!isThrottled(cause)) throw cause
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
  return read()
}

/**
 * Mostly stops asking a source after several slow failures in a row, so that a
 * long run ends. Now and then it tries again, and resumes when that works.
 */
export class Breaker {
  private failures = 0
  private skipped = 0
  private spared: number

  constructor(
    private readonly paused: () => Error,
    private readonly now: () => number = Date.now,
    private readonly pause = ARTWORK_PAUSE,
  ) {
    this.spared = pause.spared
  }

  async run<T>(read: (idleMs: number) => Promise<T>): Promise<T> {
    const probing = this.failures >= this.pause.failures
    if (probing && this.skipped < this.spared) {
      this.skipped += 1
      throw this.paused()
    }
    this.skipped = 0
    const start = this.now()
    try {
      const result = await read(probing ? PROBE_TIMEOUT_MS : IDLE_TIMEOUT_MS)
      this.failures = 0
      this.spared = this.pause.spared
      return result
    } catch (cause) {
      if (this.now() - start >= SLOW_FAILURE_MS) this.failures += 1
      if (probing) this.spared = Math.min(this.spared * 2, this.pause.maxSpared)
      throw cause
    }
  }
}

const previewBreaker = () =>
  new Breaker(() => new Error("not tried, because others did not load"), Date.now, PREVIEW_PAUSE)

export interface ContentParts {
  scheme: "ipfs" | "onchfs"
  cid: string
  path: string
}

export function contentParts(uri: string): ContentParts {
  const match = /^(ipfs|onchfs):\/\/([^/?#]+)([^?#]*)?([?#].*)?$/i.exec(uri)
  if (!match) {
    throw new ArchiveError(
      `Unsupported generator URI: ${uri}`,
      "refused",
      "its generator code is not on IPFS or onchfs",
    )
  }
  return {
    scheme: match[1]!.toLowerCase() as "ipfs" | "onchfs",
    cid: match[2]!,
    path: (match[3] ?? "").replace(/^\/+/, ""),
  }
}

export function referenceValues(content: Uint8Array, path: string): string[] {
  const text = new TextDecoder().decode(content)
  const matches: RegExpMatchArray[] = []
  if (/\.(?:html?|svg)$/i.test(path)) {
    matches.push(...text.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi))
    matches.push(...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi))
  }
  if (/\.css$/i.test(path)) matches.push(...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi))
  if (/\.(?:js|mjs)$/i.test(path)) {
    matches.push(
      ...text.matchAll(/\b(?:import|export)\s+(?:[^"';()]*?\s+from\s*)?["']([^"']+)["']/g),
    )
    matches.push(...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g))
  }
  return matches.map(match => match[1]?.trim()).filter((value): value is string => Boolean(value))
}

function referencedPaths(content: Uint8Array, currentPath: string): string[] {
  const output = new Set<string>()
  for (const value of referenceValues(content, currentPath)) {
    if (/^(?:[a-z]+:|\/\/|#|data:|blob:)/i.test(value)) continue
    const withoutState = value.split(/[?#]/, 1)[0]!
    const base = currentPath.includes("/") ? dirname(currentPath) : ""
    const normalized = join(base, withoutState).split(sep).join("/").replace(/^\.\//, "")
    if (normalized && !normalized.startsWith("../")) output.add(normalized)
  }
  return [...output]
}

function onchfsResolver(chain: ChainId): (uri: string) => Promise<OnchfsResponse> {
  const network = ONCHFS_WORKER_NETWORKS.find(item => item.slug === chainSlug(chain))
  if (!network) throw new Error(`No onchfs resolver for ${chain}`)
  return onchfs.resolver.create([
    { blockchain: network.blockchain as never, rpcs: [...network.rpcs] },
  ]) as unknown as ReturnType<typeof onchfsResolver>
}

export interface Artwork {
  files: Map<string, Uint8Array>
  /** What was checked while downloading, for the progress output. */
  note?: string
}

/** Downloads generator code and previews for one run. */
export class ArtworkSource {
  /** Blocks of the last artwork whose folder was unique to one token. */
  private known: Blocks = new Map()
  private idleMs = IDLE_TIMEOUT_MS
  private readonly artworks = new Breaker(() => new ArchiveError(NOT_TRIED, "failed"))
  // Separate, because often just one kind has been lost.
  private readonly previews = {
    thumbnail: previewBreaker(),
    display: previewBreaker(),
  }

  constructor(
    private readonly gateways: string[],
    private readonly fetcher: Fetcher,
    private readonly fetchUri: FetchUri,
  ) {}

  private async fromGateway<T>(
    gateway: string,
    cid: string,
    format: "car" | "raw",
    parse: (bytes: Uint8Array) => T,
  ): Promise<T> {
    const url = `${gateway.replace(/\/+$/, "")}/ipfs/${cid}?format=${format}`
    return retryThrottled(() =>
      withIdleTimeout(this.idleMs, async (signal, alive) => {
        const response = await this.fetcher(url, {
          headers: { accept: `application/vnd.ipld.${format}` },
          signal,
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const type = response.headers.get("content-type") ?? ""
        if (!new RegExp(`application/(vnd\\.ipld\\.${format}|octet-stream)`, "i").test(type)) {
          throw new Error(`unexpected content-type ${type || "(missing)"}`)
        }
        return parse(await readBody(response, alive))
      }),
    )
  }

  /** The complete artwork. A CAR that was cut short or altered counts as a failed gateway. */
  private async complete(
    cid: string,
  ): Promise<{ blocks: Blocks; extracted: ExtractedCar; gateway: string }> {
    const extract = (bytes: Uint8Array) => {
      const blocks = parseCar(bytes)
      try {
        return { blocks, extracted: extractBlocks(blocks, cid) }
      } catch (cause) {
        // Every gateway serves the same content, so another one cannot help.
        throw cause instanceof MissingBlockError
          ? cause
          : new ArchiveError(errorText(cause), "refused")
      }
    }
    const errors: string[] = []
    for (const gateway of this.gateways) {
      try {
        return { ...(await this.fromGateway(gateway, cid, "car", extract)), gateway }
      } catch (cause) {
        if (cause instanceof ArchiveError) throw cause
        errors.push(`${gateway}: ${errorText(cause)}`)
      }
    }
    const summary = [...new Set(errors.map(error => error.slice(error.indexOf(": ") + 2)))]
    throw new ArchiveError(
      `No trustless gateway returned a CAR for ${cid}:\n${errors.join("\n")}`,
      "failed",
      `its files could not be downloaded from IPFS (${summary.join("; ")})`,
    )
  }

  /**
   * Early Tezos tokens each have their own folder, in which only the page with
   * the seed differs. Read the folder's listing and download just what is new.
   */
  private async missingBlocks(cid: string): Promise<Blocks | null> {
    for (const gateway of this.known.size > 0 ? this.gateways : []) {
      try {
        const root = await this.fromGateway(gateway, cid, "raw", bytes => rawBlock(cid, bytes))
        const links = directoryLinks(root)
        const missing = links?.filter(link => !this.known.has(blockKey(link)))
        if (!links || !missing || missing.length === links.length) return null
        const blocks: Blocks = new Map(this.known)
        blocks.set(blockKey(root.cid), root)
        for (const link of missing) {
          const added = await this.fromGateway(gateway, cidText(link), "car", parseCar)
          for (const [key, block] of added) blocks.set(key, block)
        }
        return blocks
      } catch {
        // The complete download below reports what is wrong, if anything is.
      }
    }
    return null
  }

  private async ipfs(cid: string, perToken: boolean): Promise<Artwork> {
    const partial = perToken ? await this.missingBlocks(cid) : null
    if (partial) {
      try {
        const extracted = extractBlocks(partial, cid)
        this.known = partial
        return { files: extracted.files }
      } catch {
        // Fall back to the complete download.
      }
    }
    const { blocks, extracted, gateway } = await this.complete(cid)
    if (perToken) this.known = blocks
    return {
      files: extracted.files,
      note: `verified ${extracted.blocks} CAR blocks from ${gateway}`,
    }
  }

  private async onchfs(chain: ChainId, cid: string, entry: string): Promise<Artwork> {
    const read = onchfsResolver(chain)
    const fromChain = async <T>(path: string, call: () => Promise<T>): Promise<T> => {
      try {
        return await retryThrottled(() => withIdleTimeout(CHAIN_TIMEOUT_MS, call))
      } catch (cause) {
        throw new ArchiveError(
          `onchfs ${cid}/${path}: ${errorText(cause)}`,
          "failed",
          "its files could not be read from the chain",
        )
      }
    }
    // Ethereum and Base expose the directory itself, which is exact. Elsewhere,
    // follow the references found in the code, starting from the entry file.
    const listed = isEvmChain(chain)
      ? await fromChain("", () =>
          listEvmOnchfsFiles(chain, cid, { resolver: { ipfsGateways: [], onchfs: null } }),
        )
      : null
    const files = new Map<string, Uint8Array>()
    const queue = listed ? listed.map(path => path || entry) : [entry]
    const visited = new Set<string>()
    while (queue.length > 0) {
      // Every path here comes from the chain or the artwork, so none can be trusted.
      const path = safeFilePath(queue.shift()!)
      if (visited.has(path)) continue
      visited.add(path)
      const response = await fromChain(path, () => read(`/${cid}/${path}`))
      if (response.status === 308 && response.headers.Location) {
        queue.push(response.headers.Location.replace(/^\/+/, "").replace(`${cid}/`, ""))
        continue
      }
      if (response.status !== 200) {
        throw new ArchiveError(
          `onchfs ${cid}/${path}: HTTP ${response.status}`,
          "failed",
          `one of its files could not be read from the chain (${path}: HTTP ${response.status})`,
        )
      }
      let content = response.content
      if (String(response.headers["content-encoding"] ?? "").toLowerCase() === "gzip") {
        content = new Uint8Array(gunzipSync(content))
      }
      files.set(path, content)
      if (!listed) queue.push(...referencedPaths(content, path))
    }
    return { files }
  }

  /** All files of a token's generator, by path. */
  artwork(token: WhitehashToken, parts: ContentParts, entry: string): Promise<Artwork> {
    return this.artworks.run(idleMs => {
      this.idleMs = idleMs
      return parts.scheme === "ipfs"
        ? this.ipfs(parts.cid, token.generatorUri === null)
        : this.onchfs(token.chain, parts.cid, entry)
    })
  }

  preview(
    kind: "thumbnail" | "display",
    uri: string,
    chain: ChainId,
  ): Promise<{ bytes: Uint8Array; contentType: string | null }> {
    return this.previews[kind].run(idleMs =>
      retryThrottled(() =>
        withIdleTimeout(idleMs, async (signal, alive) => {
          const response = await this.fetchUri(uri, { chain, signal })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          alive()
          const bytes = await readBody(response, alive)
          return { bytes, contentType: response.headers.get("content-type") }
        }),
      ),
    )
  }
}

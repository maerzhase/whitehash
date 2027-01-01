/**
 * Writes an archive folder so that it can be continued after any interruption.
 *
 * - `.whitehash-unfinished/` exists while a run is writing, and after one that
 *   was cut short. Each line of its journal is a token that was saved completely.
 * - A token is built in there and moved into place when it is whole. Its
 *   `integrity.json` comes last, so a folder without one is never trusted.
 *   `archive-entry.json` lets a run recognize it when the manifest does not list it.
 * - A later run reuses a saved token only after checking every hash again.
 */
import { createHash } from "node:crypto"
import {
  appendFile,
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { dirname, extname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import type { WhitehashToken } from "@whitehash/chain-reader"
import { ARTWORK_IFRAME_SANDBOX, chainSlug, isEvmChain } from "@whitehash/core"
import { artifactDestination, safeFilePath } from "./car.js"
import {
  ArtworkSource,
  contentParts,
  type ContentParts,
  type Fetcher,
  type FetchUri,
  NOT_TRIED,
} from "./download.js"
import {
  ArchiveError,
  type ArchiveGaps,
  describeGaps,
  safeText,
  type SkippedToken,
  tokenLabel,
} from "./report.js"
import {
  type ArchivedToken,
  type ArchivedTokenState,
  type ArchiveManifest,
  artifactPath,
  checkReferences,
  fileHashes,
  ENTRY_FILE,
  isOwned,
  isRewrittenFile,
  isSystemFile,
  TokenVerifier,
  UNFINISHED_DIR,
  verifyManifest,
} from "./verify.js"

/** Trouble with this computer's disk, which the next token would run into as well. */
const LOCAL_ERRORS = new Set([
  "EACCES",
  "EDQUOT",
  "EIO",
  "EMFILE",
  "ENFILE",
  "ENOSPC",
  "EPERM",
  "EROFS",
])

/** Folders that this process is writing to. */
const writing = new Set<string>()

/** Smaller files are not worth sharing on disk. */
const MIN_SHARED_BYTES = 16 * 1024

export interface WriteArchiveOptions {
  tokens: WhitehashToken[]
  /** How many tokens there were before a limit was applied. */
  found: number
  /** Tokens already known to be missing. */
  skipped?: SkippedToken[]
  warnings?: string[]
  /** Chains that were not read completely, whose saved tokens are kept as they are. */
  unreadChains?: ReadonlySet<string>
  addresses: string[]
  /** Set for a project archive, whose tokens share generator folders. */
  project?: ArchiveManifest["project"]
  outDir: string
  gateways: string[]
  fetcher: Fetcher
  fetchUri: FetchUri
  onProgress?: (message: string) => void
}

const sha256 = (content: Uint8Array) => createHash("sha256").update(content).digest("hex")
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

function safeSegment(value: string): string {
  const output = value.replace(/[^a-zA-Z0-9._:-]/g, "_")
  if (!output || output === "." || output === "..") throw new Error(`Unsafe path segment: ${value}`)
  return output
}

function html(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function stringify(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item), 2) +
    "\n"
  )
}

function renderSuffix(token: WhitehashToken): string {
  if (!token.artifactUri) return ""
  const start = token.artifactUri.search(/[?#]/)
  return start < 0 ? "" : token.artifactUri.slice(start)
}

function imageExtension(uri: string, contentType: string | null): string {
  const pathExtension = extname(uri.split(/[?#]/, 1)[0] ?? "")
  if (/^\.[a-zA-Z0-9]{1,8}$/.test(pathExtension)) return pathExtension
  const known: Record<string, string> = {
    "image/avif": ".avif",
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/svg+xml": ".svg",
    "image/webp": ".webp",
  }
  return known[(contentType ?? "").split(";", 1)[0]!.toLowerCase()] ?? ".bin"
}

function tokenWrapper(token: WhitehashToken, source: string): string {
  const title = html(token.name ?? `${token.contract} #${token.tokenId}`)
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>html,body,iframe{width:100%;height:100%;margin:0;border:0;background:#000}body{overflow:hidden}</style></head>
<body><iframe title="${title}" sandbox="${ARTWORK_IFRAME_SANDBOX}" src="${html(source)}${html(renderSuffix(token))}"></iframe></body></html>\n`
}

function gallery(manifest: ArchiveManifest): string {
  const cards = manifest.tokens
    .map(
      token =>
        `<li><a href="./${html(token.path)}/index.html">${html(token.name ?? `${token.contract} #${token.tokenId}`)}</a><small>${html(token.chain)} · ${html(token.artifact)}</small></li>`,
    )
    .join("\n")
  const gaps = manifest.incomplete
    ? `<section><h2>This archive is incomplete</h2><pre>${html(describeGaps(manifest.incomplete).join("\n"))}</pre></section>`
    : ""
  const title = html(manifest.project?.name ?? "whitehash archive")
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:16px system-ui;background:#090909;color:#eee;max-width:70rem;margin:3rem auto;padding:0 1rem}ul{display:grid;grid-template-columns:repeat(auto-fill,minmax(16rem,1fr));gap:1rem;padding:0}li{list-style:none;border:1px solid #333;padding:1rem}a{color:#fff}small{display:block;color:#999;margin-top:.5rem}section{border:1px solid #a60;padding:0 1rem}pre{white-space:pre-wrap}</style></head><body><h1>${title}</h1><p>${manifest.tokens.length} artwork${manifest.tokens.length === 1 ? "" : "s"}, preserved from public infrastructure.</p>${gaps}<ul>${cards}</ul></body></html>\n`
}

/** Why there is nothing to archive, or null when there is. */
function missingArtwork(token: WhitehashToken): ArchiveError | null {
  const noGenerator = (kind: "unavailable" | "failed", reason: string) =>
    new ArchiveError("Tokens were found, but none had an archiveable generator", kind, reason)
  if (!token.generatorUri && !token.artifactUri) {
    if (token.generatorUnread) {
      return noGenerator("failed", "the document that names its generator code could not be loaded")
    }
    if (token.recoveredFrom === "contract") {
      return noGenerator(
        "unavailable",
        "its metadata is offline and its generator code could not be located from the contract",
      )
    }
    return token.raw
      ? noGenerator("unavailable", "no generator found; it may not be revealed yet")
      : noGenerator("failed", "its metadata could not be read")
  }
  // The placeholder shown before a reveal has an artifact of its own.
  if (!token.assigned && !/[?&]fxhash=/.test(token.artifactUri ?? "")) {
    return noGenerator("unavailable", "no generator found; it may not be revealed yet")
  }
  // Without its seed, the code would draw some other artwork.
  if (token.recoveredFrom === "contract" && !token.artifactUri) {
    return new ArchiveError(
      "The seeds this artwork is drawn from could not all be read",
      "failed",
      "the seeds it is drawn from could not all be read",
    )
  }
  return null
}

function tokenState(token: WhitehashToken): ArchivedTokenState {
  return {
    iterationHash: token.iterationHash,
    artifactUri: token.artifactUri,
    generatorUri: token.generatorUri,
    metadataUri: token.metadataUri,
    assigned: token.assigned,
  }
}

const PREVIEWS = ["thumbnail", "display"] as const

/** Reuse a saved file's disk space where the file system can, or copy it. */
async function shareFile(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  try {
    await copyFile(source, destination, constants.COPYFILE_FICLONE_FORCE)
  } catch {
    await rm(destination, { force: true })
    await link(source, destination).catch(() => copyFile(source, destination))
  }
}

function asArchiveError(cause: unknown): ArchiveError {
  if (cause instanceof ArchiveError) return cause
  return (cause as NodeJS.ErrnoException | null)?.code === "ENOENT"
    ? new ArchiveError(errorText(cause), "refused", "it refers to a file that it does not contain")
    : new ArchiveError(errorText(cause), "refused")
}

/** Hashes of a folder's artwork files, by path below `artifact/`. */
type ArtifactHashes = Map<string, string>

class ArchiveWriter {
  private readonly root: string
  private readonly unfinished: string
  private readonly source: ArtworkSource
  private readonly verifier: TokenVerifier
  /** Tokens saved by earlier runs, by path. */
  private readonly earlier = new Map<string, ArchivedToken>()
  /** Checked folders that hold a generator's files in `artifact/`, by generator. */
  private readonly generators = new Map<string, string>()
  private readonly brokenGenerators = new Map<string, ArchiveError>()
  /** A checked copy of each file's content, by hash. */
  private readonly saved = new Map<string, string>()
  reused = 0
  private locked = false
  private claimed = false
  /** Whether an earlier run into this folder was cut short. */
  private interrupted = false
  /** Artworks an earlier run skipped, by path, and whether it even tried them. */
  private readonly skippedEarlier = new Map<string, "tried" | "untried">()

  constructor(private readonly options: WriteArchiveOptions) {
    this.root = resolve(options.outDir)
    this.unfinished = join(this.root, UNFINISHED_DIR)
    this.source = new ArtworkSource(options.gateways, options.fetcher, options.fetchUri)
    this.verifier = new TokenVerifier(this.root, this.unfinished)
  }

  private get journal(): string {
    return join(this.unfinished, "saved.jsonl")
  }

  private progress(message: string): void {
    this.options.onProgress?.(safeText(message))
  }

  /** Refuse to write while another run does. A run that was killed does not count. */
  private async lock(): Promise<void> {
    const path = join(this.unfinished, "process")
    const busy = (pid: number) =>
      new Error(
        `Another run is writing to this folder (process ${pid}). Wait until it has finished.\n` +
          `If there is no such run, delete ${path} and try again.`,
      )
    if (writing.has(this.root)) throw busy(process.pid)
    writing.add(this.root)
    this.locked = true
    const read = async () => Number(await readFile(path, "utf8").catch(() => ""))
    await mkdir(this.unfinished, { recursive: true })
    const claim = () => writeFile(path, String(process.pid), { flag: "wx" })
    try {
      await claim()
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause
      // Empty while another run is just creating it.
      const pid = (await read()) || (await sleep(200).then(read))
      if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && isRunning(pid)) {
        throw busy(pid)
      }
      await rm(path, { force: true })
      // Another run may be taking over at the same time. The last claim counts.
      await claim().catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== "EEXIST") throw cause
      })
      await sleep(100)
      const owner = await read()
      if (owner !== process.pid) throw busy(owner)
    }
    this.claimed = true
  }

  /** Let other runs write to the folder again. */
  async release(): Promise<void> {
    if (this.claimed) await rm(join(this.unfinished, "process"), { force: true })
    if (this.locked) writing.delete(this.root)
  }

  async open(): Promise<void> {
    this.interrupted = (await stat(this.unfinished).catch(() => null)) !== null
    await this.lock()
    const manifest = await readFile(join(this.root, "manifest.json"), "utf8").catch(() => "{}")
    const journal = await readFile(this.journal, "utf8").catch(() => "")
    const parse = (text: string): unknown => {
      try {
        return JSON.parse(text)
      } catch {
        return null // such as a line that was cut short
      }
    }
    const { tokens: listed, incomplete } = (parse(manifest) ?? {}) as Partial<ArchiveManifest>
    for (const token of Array.isArray(incomplete?.skipped) ? incomplete.skipped : []) {
      if (typeof token?.chain !== "string" || !token.contract || !token.tokenId) continue
      const untried = token.reason === NOT_TRIED
      this.skippedEarlier.set(tokenPath(token), untried ? "untried" : "tried")
    }
    const entries = [
      ...(Array.isArray(listed) ? listed : []),
      ...journal.split("\n").map(line => parse(line) as ArchivedToken | null),
    ]
    for (const entry of entries) {
      if (typeof entry?.path === "string") this.earlier.set(entry.path, entry)
    }
    await rm(join(this.unfinished, "stage"), { recursive: true, force: true })
    // Ends a line that was cut short, so that it cannot spoil the next one.
    await appendFile(this.journal, "\n")
  }

  /**
   * Positions of the tokens in the order to save them. What failed before comes
   * last, so that it cannot keep the same other artworks from being tried each time.
   */
  order(tokens: WhitehashToken[]): number[] {
    const rank = (token: WhitehashToken): number => {
      const path = tokenPath(token)
      const before = this.skippedEarlier.get(path)
      if (before) return before === "untried" ? 0 : 2
      // Previews are not recorded as untried, so vary which ones come first.
      return this.earlier.get(path)?.missingPreviews ? 3 + Math.random() : 1
    }
    const ranks = tokens.map(rank)
    return [...ranks.keys()].sort((a, b) => ranks[a]! - ranks[b]! || a - b)
  }

  /** An empty folder to build the next token or generator in. */
  private async stage(name: "token" | "generator"): Promise<string> {
    const directory = join(this.unfinished, "stage", name)
    await rm(directory, { recursive: true, force: true })
    await mkdir(join(directory, "artifact"), { recursive: true })
    return directory
  }

  /** Move a staged folder into place, then record its hashes, which makes it count. */
  private async commit(stage: string, target: string, expected: ArtifactHashes): Promise<void> {
    await mkdir(target, { recursive: true })
    if ((await lstat(target)).isSymbolicLink()) {
      throw new ArchiveError(
        `Will not write through a symbolic link: ${target}`,
        "refused",
        "its folder in the archive is a symbolic link",
      )
    }
    await rm(join(target, "integrity.json"), { force: true })
    for (const name of await readdir(target)) {
      if (isOwned(name)) await rm(join(target, name), { recursive: true, force: true })
    }
    for (const name of await readdir(stage)) await rename(join(stage, name), join(target, name))
    const hashes = await fileHashes(target)
    for (const [path, hash] of expected) {
      if (hashes[`artifact/${path}`] !== hash) {
        throw new ArchiveError(
          `${path} does not read back as it was written`,
          "failed",
          "its files do not read back from this disk as they were written",
        )
      }
    }
    for (const path of Object.keys(hashes)) {
      if (isSystemFile(path) && !expected.has(path.replace(/^artifact\//, ""))) delete hashes[path]
    }
    await writeFile(join(stage, "integrity.json"), stringify(hashes))
    await rename(join(stage, "integrity.json"), join(target, "integrity.json"))
    this.remember(target, expected)
  }

  private remember(directory: string, hashes: ArtifactHashes): void {
    for (const [path, hash] of hashes) {
      if (!this.saved.has(hash)) this.saved.set(hash, join(directory, "artifact", path))
    }
  }

  private async recordedHashes(directory: string): Promise<ArtifactHashes> {
    const integrity = JSON.parse(
      await readFile(join(directory, "integrity.json"), "utf8"),
    ) as Record<string, string>
    return new Map(
      Object.entries(integrity).flatMap(([path, hash]) =>
        path.startsWith("artifact/") && !isRewrittenFile(path)
          ? [[path.slice("artifact/".length), hash]]
          : [],
      ),
    )
  }

  /** Download a generator into `stage/artifact` and check it. */
  private async download(
    token: WhitehashToken,
    parts: ContentParts,
    entry: string,
    stage: string,
  ): Promise<ArtifactHashes> {
    const { files, note } = await this.source.artwork(token, parts, entry)
    const artifact = join(stage, "artifact")
    const hashes: ArtifactHashes = new Map()
    for (const [name, content] of files) {
      const destination = artifactDestination(artifact, name)
      const hash = sha256(content)
      const copy = content.length >= MIN_SHARED_BYTES ? this.saved.get(hash) : undefined
      if (copy) await shareFile(copy, destination)
      else {
        await mkdir(dirname(destination), { recursive: true })
        await writeFile(destination, content)
      }
      hashes.set(safeFilePath(name), hash)
    }
    await checkReferences(artifact, listing(token, parts))
    if (note) this.progress(`  ${note}`)
    return hashes
  }

  /**
   * Put a token's generator in place: shared with the rest of the project, or
   * in the token's own folder. Each generator is downloaded once per run.
   */
  private async placeGenerator(
    token: WhitehashToken,
    parts: ContentParts,
    entry: string,
    stage: string,
  ): Promise<{ generator?: string; page: string; hashes: ArtifactHashes; files: number }> {
    const key = generatorKey(token, parts, entry)
    const broken = this.brokenGenerators.get(key)
    if (broken) throw broken
    const shared = this.options.project !== undefined
    const path = `generators/${key}`
    const directory = join(this.root, path)
    try {
      if (shared) {
        if (!this.generators.has(key)) await this.openSharedGenerator(token, parts, entry, path)
        const { size } = await this.recordedHashes(directory)
        const page = await startPage(directory, entry)
        await rm(join(stage, "artifact"), { recursive: true })
        return { generator: path, page, hashes: new Map(), files: size }
      }
      const source = this.generators.get(key)
      let hashes: ArtifactHashes
      if (source) {
        hashes = await this.recordedHashes(source)
        for (const name of hashes.keys()) {
          await shareFile(join(source, "artifact", name), join(stage, "artifact", name))
        }
      } else hashes = await this.download(token, parts, entry, stage)
      return { page: await startPage(stage, entry), hashes, files: hashes.size }
    } catch (cause) {
      if (isLocalError(cause)) throw cause
      const error = asArchiveError(cause)
      if (!this.generators.has(key)) this.brokenGenerators.set(key, error)
      throw error
    }
  }

  private async openSharedGenerator(
    token: WhitehashToken,
    parts: ContentParts,
    entry: string,
    path: string,
  ): Promise<void> {
    const directory = join(this.root, path)
    try {
      await this.verifier.verifyGenerator(path, listing(token, parts))
    } catch {
      const stage = await this.stage("generator")
      const hashes = await this.download(token, parts, entry, stage)
      await this.commit(stage, directory, hashes)
      this.verifier.trustGenerator(path)
    }
    this.generators.set(generatorKey(token, parts, entry), directory)
    this.remember(directory, await this.recordedHashes(directory))
  }

  /** The name of a preview that was saved before and is still as recorded. */
  private async savedPreview(
    directory: string,
    kind: (typeof PREVIEWS)[number],
  ): Promise<string | null> {
    try {
      const integrity = JSON.parse(
        await readFile(join(directory, "integrity.json"), "utf8"),
      ) as Record<string, string>
      for (const [name, hash] of Object.entries(integrity)) {
        if (!isOwned(name) || !name.startsWith(`${kind}.`)) continue
        if (sha256(await readFile(join(directory, name))) === hash) return name
      }
    } catch {
      // Nothing was saved here before.
    }
    return null
  }

  /** `settled` are the previews of an up-to-date copy, which need no download. */
  private async savePreviews(
    token: WhitehashToken,
    stage: string,
    target: string,
    settled: (kind: (typeof PREVIEWS)[number]) => boolean,
  ): Promise<("thumbnail" | "display")[]> {
    const missing: ("thumbnail" | "display")[] = []
    for (const kind of PREVIEWS) {
      const uri = kind === "thumbnail" ? token.thumbnailUri : token.displayUri
      if (!uri) continue
      const file = await this.savedPreview(target, kind)
      if (file && settled(kind)) {
        await copyFile(join(target, file), join(stage, file))
        continue
      }
      try {
        const { bytes, contentType } = await this.source.preview(kind, uri, token.chain)
        await writeFile(join(stage, `${kind}${imageExtension(uri, contentType)}`), bytes)
      } catch (cause) {
        if (isLocalError(cause)) throw cause
        this.progress(`  ${kind} skipped: ${errorText(cause)}`)
        missing.push(kind)
        // An image from an earlier run is better than none. The next run asks again.
        if (file) await copyFile(join(target, file), join(stage, file))
      }
    }
    return missing
  }

  /** A saved token whose files are all still as recorded, or null. */
  async intact(path: string): Promise<ArchivedToken | null> {
    const candidates = [this.earlier.get(path), await this.recordedEntry(path)].filter(
      entry => entry !== undefined,
    )
    for (const entry of candidates) {
      try {
        await this.verifier.verify(entry)
        return entry
      } catch (cause) {
        if (isLocalError(cause)) throw cause
      }
    }
    if (candidates[0]) {
      const label = tokenLabel(candidates[0])
      this.progress(`  ${label}: the saved copy is damaged, so it is not reused`)
    }
    return null
  }

  /** What a token's folder says about itself, for when the manifest does not list it. */
  private async recordedEntry(path: string): Promise<ArchivedToken | undefined> {
    try {
      const text = await readFile(join(this.root, path, ENTRY_FILE), "utf8")
      const entry = JSON.parse(text) as ArchivedToken
      return entry.path === path && tokenPath(entry) === path ? entry : undefined
    } catch {
      return undefined
    }
  }

  private async isCurrent(entry: ArchivedToken, token: WhitehashToken): Promise<boolean> {
    const state = entry.provenance?.state
    if (!state) return false
    // Older versions missed files that only the on-chain directory lists.
    if (entry.artifact === "onchfs" && isEvmChain(entry.chain) && entry.listing !== "complete") {
      return false
    }
    // A failed or outdated read must not replace what an earlier run could read.
    if (state.assigned && !token.assigned) return true
    if (token.raw === null) return state.iterationHash === token.iterationHash
    const now = tokenState(token)
    // Not every source reports this one.
    if (!state.metadataUri || !now.metadataUri) now.metadataUri = state.metadataUri
    return (
      JSON.stringify(state) === JSON.stringify(now) &&
      (await readFile(join(this.root, entry.path, "metadata.json"), "utf8")) ===
        stringify(token.raw)
    )
  }

  /** Save one token, or return the copy an earlier run saved. */
  async save(token: WhitehashToken, position: string): Promise<ArchivedToken> {
    const path = tokenPath(token)
    const target = join(this.root, path)
    const earlier = await this.intact(path)
    const current = earlier !== null && (await this.isCurrent(earlier, token))
    if (current && !earlier.missingPreviews) {
      this.reuse(token, earlier)
      return earlier
    }
    if (current) this.shareGenerator(token, earlier)
    try {
      const unavailable = missingArtwork(token)
      if (unavailable) throw unavailable
      this.progress(`${position} ${tokenLabel(token)}`)
      if (token.recoveredFrom === "contract") {
        this.progress("  metadata offline; rebuilt seed and generator from contract state")
      }
      const parts = contentParts((token.generatorUri ?? token.artifactUri)!)
      const entry = safeFilePath(parts.path)
      const stage = await this.stage("token")
      const settled = (kind: "thumbnail" | "display") =>
        current && !earlier.missingPreviews?.includes(kind)
      let missingPreviews: ArchivedToken["missingPreviews"]
      if (current) {
        missingPreviews = await this.savePreviews(token, stage, target, settled)
        if (missingPreviews.length === earlier.missingPreviews?.length) {
          this.reused += 1
          return earlier
        }
      }
      const placed = await this.placeGenerator(token, parts, entry, stage)
      const { generator, hashes, files } = placed
      const provenance = {
        format: 1 as const,
        observedAt: new Date().toISOString(),
        state: tokenState(token),
      }
      missingPreviews ??= await this.savePreviews(token, stage, target, settled)
      const wrapper = `${artifactPath({ path, generator })}/${placed.page}`
      await writeFile(join(stage, "metadata.json"), stringify(token.raw))
      await writeFile(join(stage, "provenance.json"), stringify(provenance))
      await writeFile(join(stage, "index.html"), tokenWrapper(token, wrapper))
      const archived: ArchivedToken = {
        chain: token.chain,
        contract: token.contract,
        tokenId: token.tokenId,
        name: token.name,
        path,
        artifact: parts.scheme,
        files,
        ...(generator ? { generator } : {}),
        ...(missingPreviews.length > 0 ? { missingPreviews } : {}),
        ...(listing(token, parts) ? { listing: listing(token, parts) } : {}),
        provenance,
      }
      await writeFile(join(stage, ENTRY_FILE), stringify(archived))
      await this.commit(stage, target, hashes)
      await this.verifier.verify(archived)
      await appendFile(this.journal, `${JSON.stringify(archived)}\n`)
      if (!generator) this.generators.set(generatorKey(token, parts, entry), target)
      return archived
    } catch (cause) {
      if (isLocalError(cause)) throw cause
      // The earlier copy is replaced only once the new one is whole.
      const kept = earlier && (await this.intact(path))
      if (!kept) throw cause
      this.progress(`  kept the earlier copy: ${errorText(cause)}`)
      if (!current) throw new KeptError(kept, asArchiveError(cause))
      return kept
    }
  }

  private reuse(token: WhitehashToken, entry: ArchivedToken): void {
    this.reused += 1
    this.shareGenerator(token, entry)
  }

  /** Let tokens copy the generator of one that is already saved. */
  private shareGenerator(token: WhitehashToken, entry: ArchivedToken): void {
    // In a project archive, only the shared folders are looked at.
    if (this.options.project) return
    const uri = entry.provenance?.state.generatorUri ?? entry.provenance?.state.artifactUri
    if (entry.generator || !uri) return
    const parts = contentParts(uri)
    const key = generatorKey(token, parts, safeFilePath(parts.path))
    if (!this.generators.has(key)) this.generators.set(key, join(this.root, entry.path))
  }

  /** Saved tokens that this run did not look at because their chain could not be read. */
  async unvisited(chains: ReadonlySet<string>, visited: Set<string>): Promise<ArchivedToken[]> {
    const output: ArchivedToken[] = []
    for (const [path, entry] of this.earlier) {
      if (visited.has(path) || !chains.has(entry.chain)) continue
      const intact = await this.intact(path)
      if (intact) output.push(intact)
    }
    return output
  }

  async finish(manifest: ArchiveManifest): Promise<void> {
    for (const [name, content] of [
      ["index.html", gallery(manifest)],
      ["manifest.json", stringify(manifest)],
    ] as const) {
      await writeFile(join(this.unfinished, name), content)
      await rename(join(this.unfinished, name), join(this.root, name))
    }
    await verifyManifest(this.root)
    await rm(this.unfinished, { recursive: true })
  }

  /**
   * After a run that saved nothing, leave the folder as it was. What an earlier
   * run finished is still finished, and what it did not is still unfinished.
   */
  async discard(): Promise<void> {
    if (!this.interrupted || this.earlier.size === 0)
      await rm(this.unfinished, { recursive: true, force: true })
  }
}

/** The new version of a token could not be saved, but an earlier one is still there. */
class KeptError extends Error {
  constructor(
    readonly kept: ArchivedToken,
    override readonly cause: ArchiveError,
  ) {
    super(cause.message)
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM"
  }
}

function isLocalError(cause: unknown): boolean {
  return LOCAL_ERRORS.has((cause as NodeJS.ErrnoException | null)?.code ?? "")
}

function tokenPath(token: { chain: string; contract: string; tokenId: string }): string {
  return [token.chain, token.contract, token.tokenId].map(safeSegment).join("/")
}

function listing(token: WhitehashToken, parts: ContentParts): "complete" | undefined {
  return parts.scheme === "onchfs" && isEvmChain(token.chain) ? "complete" : undefined
}

/** Tokens with the same key have the same artwork files. */
function generatorKey(token: WhitehashToken, parts: ContentParts, entry: string): string {
  if (parts.scheme === "ipfs") return safeSegment(`ipfs-${parts.cid}`)
  const key = safeSegment(`${chainSlug(token.chain)}-onchfs-${parts.cid}`)
  // Without a directory listing, which files are found depends on the first one.
  return isEvmChain(token.chain) || entry === "index.html"
    ? key
    : `${key}-${sha256(new TextEncoder().encode(entry)).slice(0, 12)}`
}

/** The artwork's start page, which for a folder is the index page inside it. */
async function startPage(directory: string, entry: string): Promise<string> {
  for (const page of [entry, `${entry}/index.html`]) {
    const found = await stat(join(directory, "artifact", page)).catch(() => null)
    if (found?.isFile()) return page
  }
  throw new ArchiveError(`The artwork has no ${entry}`, "refused", "its start page is missing")
}

/**
 * Save tokens into an archive folder, continuing from what is already there.
 * Rejects when nothing could be saved, and on trouble with the local disk.
 */
export async function writeArchive(options: WriteArchiveOptions): Promise<ArchiveManifest> {
  const writer = new ArchiveWriter(options)
  const saved: (ArchivedToken | undefined)[] = []
  const kept: ArchivedToken[] = []
  const skipped: SkippedToken[] = []
  const warnings = [...(options.warnings ?? [])]
  const failures: unknown[] = []
  const total = options.tokens.length
  try {
    await writer.open()
    for (const token of options.skipped ?? []) {
      const intact = await writer.intact(tokenPath(token))
      if (intact) kept.push(intact)
      else skipped.push(token)
    }
    for (const index of writer.order(options.tokens)) {
      const token = options.tokens[index]!
      try {
        saved[index] = await writer.save(token, `[${index + 1}/${total}]`)
      } catch (cause) {
        if (isLocalError(cause)) throw cause
        if (cause instanceof KeptError) {
          saved[index] = cause.kept
          warnings.push(
            `${tokenLabel(token)} has changed, but only its earlier version is saved: ${cause.cause.reason}`,
          )
          continue
        }
        const { kind, reason } = asArchiveError(cause)
        const { chain, contract, tokenId, name } = token
        skipped.push({ chain, contract, tokenId, name, kind, reason })
        failures.push(cause)
        options.onProgress?.(
          safeText(`[${index + 1}/${total}] ${tokenLabel(token)} skipped: ${reason}`),
        )
      }
    }
    if (writer.reused > 0) {
      options.onProgress?.(`Kept ${writer.reused} of ${total} artworks that were already saved`)
    }
    if (options.unreadChains?.size) {
      const visited = new Set(options.tokens.map(tokenPath))
      kept.push(...(await writer.unvisited(options.unreadChains, visited)))
    }
    const tokens = [...saved.filter(entry => entry !== undefined), ...kept]
    if (options.project && kept.length > 0) {
      tokens.sort((a, b) => a.tokenId.localeCompare(b.tokenId, "en", { numeric: true }))
    }
    const limited = options.found > total
    const gaps: ArchiveGaps = {
      skipped,
      warnings,
      ...(limited ? { limited: { requested: total, found: options.found } } : {}),
    }
    if (tokens.length === 0) {
      await writer.discard()
      if (failures.length === 1) throw failures[0]
      throw new Error(`No artwork could be saved:\n${describeGaps(gaps).join("\n")}`)
    }
    const manifest: ArchiveManifest = {
      format: 1,
      createdAt: new Date().toISOString(),
      addresses: options.addresses,
      ...(options.project ? { project: options.project } : {}),
      tokens,
      ...(skipped.length > 0 || warnings.length > 0 || limited ? { incomplete: gaps } : {}),
    }
    await writer.finish(manifest)
    return manifest
  } catch (cause) {
    if (!isLocalError(cause)) throw cause
    throw new Error(
      `Stopped, because this computer could not read or write the archive: ${errorText(cause)}\n` +
        `Artworks that were saved are kept. Run the same command again to continue.`,
      { cause },
    )
  } finally {
    await writer.release()
  }
}

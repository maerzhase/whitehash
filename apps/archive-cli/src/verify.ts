import { createHash } from "node:crypto"
import { readFile, readdir, rename, stat, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"
import type { ChainId } from "@whitehash/core"
import { referenceValues } from "./download.js"
import { ArchiveError, type ArchiveGaps } from "./report.js"

/** Exists in an archive folder while a run writes to it, and after one that was cut short. */
export const UNFINISHED_DIR = ".whitehash-unfinished"

export interface ArchivedToken {
  chain: ChainId
  contract: string
  tokenId: string
  name: string | null
  path: string
  artifact: "ipfs" | "onchfs"
  files: number
  /**
   * Folder with the generator code, when iterations share it. Without this, the
   * code is in the token's own `artifact/` folder.
   */
  generator?: string
  /** Previews the metadata names but that could not be downloaded. */
  missingPreviews?: ("thumbnail" | "display")[]
  /**
   * Set when the files were copied from an exact directory listing. A reference
   * that points at no local file then never existed in the artwork either.
   */
  listing?: "complete"
  /**
   * Provider-observed normalized state captured while the archive was made.
   * This is comparison evidence, not a signature or a historical chain proof.
   */
  provenance?: ArchivedTokenProvenance
}

export interface ArchivedTokenState {
  iterationHash: string | null
  artifactUri: string | null
  generatorUri: string | null
  metadataUri: string | null
  assigned: boolean
}

export interface ArchivedTokenProvenance {
  format: 1
  observedAt: string
  state: ArchivedTokenState
}

export interface ArchiveManifest {
  format: 1
  createdAt: string
  addresses: string[]
  /** Set when the archive was made from a project instead of wallets. */
  project?: { chain: ChainId; id: string; name: string | null; minted: number | null }
  tokens: ArchivedToken[]
  /** Present when something is missing, so that the archive cannot pass for a complete one. */
  incomplete?: ArchiveGaps
}

export interface ArchiveVerification {
  tokens: number
  files: number
  /** What the archive itself records as missing. The files it does have are intact. */
  incomplete?: ArchiveGaps
}

/** Files that operating systems add to folders people look at. */
export const isSystemFile = (path: string) =>
  /(?:^|\/)(?:\.DS_Store|\._[^/]*|Thumbs\.db|desktop\.ini)$/i.test(path)

/** The ones that are rewritten when a folder is viewed, even if they came with the artwork. */
export const isRewrittenFile = (path: string) =>
  /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(path)

export const ENTRY_FILE = "archive-entry.json"

/** Whether a path in a token or generator folder belongs to the archive, not to the person. */
export const isOwned = (path: string) =>
  /^(?:artifact|index\.html|metadata\.json|provenance\.json|archive-entry\.json)(?:\/|$)/.test(
    path,
  ) || /^(?:thumbnail|display)\.[a-zA-Z0-9]{1,8}$/.test(path)

/**
 * SHA-256 of every file below a folder, except its own integrity record. Links
 * that a person put next to the archive's files are left out.
 */
export async function fileHashes(root: string): Promise<Record<string, string>> {
  const output: Record<string, string> = {}
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const local = relative(root, path).split(sep).join("/")
      if (entry.isDirectory()) await visit(path)
      else if (entry.isFile()) {
        // The record cannot contain its own hash. Artwork files of that name can be recorded.
        if (local === "integrity.json") continue
        output[local] = createHash("sha256")
          .update(await readFile(path))
          .digest("hex")
      } else if (isOwned(local)) {
        throw new Error(`Archive contains something other than files and folders: ${path}`)
      }
    }
  }
  await visit(root)
  return Object.fromEntries(Object.entries(output).sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * With `scratch`, a folder on the same disk, only the archive's own files have to be
 * unchanged. What a person added, edited, or removed next to them is recorded.
 */
async function checkIntegrity(directory: string, label: string, scratch?: string): Promise<number> {
  const expected = JSON.parse(await readFile(join(directory, "integrity.json"), "utf8")) as Record<
    string,
    string
  >
  const actual = await fileHashes(directory)
  const mismatchedFiles = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].filter(
    path =>
      expected[path] !== actual[path] &&
      !(Object.hasOwn(expected, path) ? isRewrittenFile(path) : isSystemFile(path)),
  )
  if (scratch && mismatchedFiles.length > 0 && !mismatchedFiles.some(isOwned)) {
    const record = join(scratch, "integrity.json")
    const all = { ...expected }
    for (const path of mismatchedFiles) {
      if (actual[path]) all[path] = actual[path]
      else delete all[path]
    }
    await writeFile(record, JSON.stringify(all, null, 2) + "\n")
    await rename(record, join(directory, "integrity.json"))
  } else if (mismatchedFiles.length > 0) {
    const listedFiles = mismatchedFiles.slice(0, 12).map(path => `  - ${path}`)
    if (mismatchedFiles.length > 12)
      listedFiles.push(`  - …and ${mismatchedFiles.length - 12} more`)
    throw new Error(
      `Archive verification failed: local files do not match their recorded integrity hashes.\n\n` +
        `Folder: ${label}\n\n` +
        `Files to inspect:\n${listedFiles.join("\n")}\n\n` +
        `What to do next:\n` +
        `  1. Restore those files, or run the command that made the archive again. It\n` +
        `     downloads damaged artworks again and keeps the others.\n` +
        `  2. Run the verifier again.\n\n` +
        `(Integrity mismatch: ${label})`,
    )
  }
  return Object.keys(actual).length
}

/** The same page without the targets of its links, which only load when clicked. */
function withoutLinks(content: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(content)
  return new TextEncoder().encode(
    text.replace(/<(?:a|area)\s[^>]*>/gi, tag =>
      tag.replace(/(\s(?:xlink:)?href\s*=\s*)(?:"[^"]*"|'[^']*')/gi, "$1''"),
    ),
  )
}

/** Check that the artwork's files only load each other. Links to websites are fine. */
export async function checkReferences(
  artifactDir: string,
  listing: ArchivedToken["listing"],
): Promise<void> {
  const inspect = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        await inspect(path)
        continue
      }
      if (!/\.(?:css|html?|js|mjs|svg)$/i.test(entry.name)) continue
      const content = new Uint8Array(await readFile(path))
      const loaded = new Set(referenceValues(withoutLinks(content), entry.name))
      for (const value of referenceValues(content, entry.name)) {
        if (/^(?:data:|blob:|#|javascript:|mailto:)/i.test(value)) continue
        if (/^(?:[a-z]+:|\/\/)/i.test(value)) {
          if (!loaded.has(value)) continue
          throw new ArchiveError(
            `External artifact reference in ${relative(artifactDir, path)}: ${value}`,
            "refused",
            "it loads something from the internet, so it may not work offline",
          )
        }
        const local = value.split(/[?#]/, 1)[0]
        if (!local) continue
        const target = resolve(dirname(path), local)
        if (!target.startsWith(resolve(artifactDir) + sep)) {
          throw new ArchiveError(
            `Artifact reference escapes its folder: ${value}`,
            "refused",
            "it refers to files outside its own folder",
          )
        }
        // Integrity hashes still catch a file that went missing.
        if (listing !== "complete") await stat(target)
      }
    }
  }
  await inspect(artifactDir)
}

function insideArchive(root: string, path: string): string {
  const directory = resolve(root, path)
  if (!directory.startsWith(resolve(root) + sep)) {
    throw new Error(`Manifest path escapes archive: ${path}`)
  }
  return directory
}

/** Path from a token's wrapper page to its generator code. */
export function artifactPath(token: Pick<ArchivedToken, "path" | "generator">): string {
  return token.generator ? `${relative(token.path, token.generator)}/artifact` : "./artifact"
}

/**
 * Verifies tokens of one archive. Generator folders that several tokens use are
 * checked once.
 */
export class TokenVerifier {
  private readonly generators = new Map<string, Promise<void>>()
  files = 0

  constructor(
    private readonly root: string,
    /** Set by a run that writes to the archive, to accept files that were added to it. */
    private readonly scratch?: string,
  ) {}

  /** Skip the check of a generator folder that was just written and checked. */
  trustGenerator(path: string): void {
    this.generators.set(path, Promise.resolve())
  }

  /** Check a shared generator folder, once. */
  verifyGenerator(path: string, listing: ArchivedToken["listing"]): Promise<void> {
    const check = async () => {
      const directory = insideArchive(this.root, path)
      this.files += await checkIntegrity(directory, path, this.scratch)
      await checkReferences(join(directory, "artifact"), listing)
    }
    let result = this.generators.get(path)
    if (!result) {
      result = check()
      this.generators.set(path, result)
    }
    return result
  }

  async verify(token: ArchivedToken): Promise<void> {
    const tokenDir = insideArchive(this.root, token.path)
    const prefix = `${artifactPath(token)}/`
    const wrapper = await readFile(join(tokenDir, "index.html"), "utf8")
    const source = /src="([^"?#]+)(?:[?#][^"]*)?"/.exec(wrapper)?.[1]
    if (!source?.startsWith(prefix) || source.length === prefix.length) {
      throw new Error(`Wrapper has no local artifact reference: ${token.path}`)
    }
    await stat(join(tokenDir, source))
    if (token.generator) {
      await this.verifyGenerator(token.generator, token.listing)
    } else {
      await checkReferences(join(tokenDir, "artifact"), token.listing)
    }
    const files = await checkIntegrity(tokenDir, token.path, this.scratch)
    if (token.provenance) {
      const localProvenance = JSON.parse(
        await readFile(join(tokenDir, "provenance.json"), "utf8"),
      ) as ArchivedTokenProvenance
      if (JSON.stringify(localProvenance) !== JSON.stringify(token.provenance)) {
        throw new Error(
          `Archive verification failed: the saved provenance record does not match the manifest.\n\n` +
            `Token: ${token.path}\n\n` +
            `What to do next:\n` +
            `  1. Restore the original provenance.json and manifest.json files.\n` +
            `  2. Run the verifier again after restoring the files.\n\n` +
            `(Provenance mismatch: ${token.path})`,
        )
      }
    }
    this.files += files
  }
}

/** Verify what a manifest lists, whether or not a run is still writing to the folder. */
export async function verifyManifest(root: string): Promise<ArchiveVerification> {
  const manifest = JSON.parse(
    await readFile(join(root, "manifest.json"), "utf8"),
  ) as ArchiveManifest
  await stat(join(root, "index.html"))
  if (manifest.tokens.length === 0) throw new Error("The archive lists no artwork")
  const verifier = new TokenVerifier(root)
  for (const token of manifest.tokens) await verifier.verify(token)
  return {
    tokens: manifest.tokens.length,
    files: verifier.files,
    ...(manifest.incomplete ? { incomplete: manifest.incomplete } : {}),
  }
}

/**
 * Check an archive's files offline. Rejects when a listed file is missing or
 * changed, and when the run that made the archive never finished. Check
 * `incomplete` in the result before treating the archive as whole.
 */
export async function verifyArchive(root: string): Promise<ArchiveVerification> {
  const unfinished = await stat(join(root, UNFINISHED_DIR)).then(
    () => true,
    () => false,
  )
  if (unfinished) {
    throw new Error(
      `This archive is not finished: the last run into this folder was interrupted.\n\n` +
        `Run the same command again. It keeps the artworks that were saved and continues\n` +
        `with the rest.`,
    )
  }
  return verifyManifest(root)
}

import { createHash } from "node:crypto"
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { WhitehashToken } from "@whitehash/chain-reader"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getWalletTokens: vi.fn(),
  fetchUri: vi.fn(),
  readProjectTokens: vi.fn(),
}))

vi.mock("@whitehash/chain-reader", () => ({
  createWhitehashClient: () => ({ ...mocks, config: {} }),
  readProjectTokens: mocks.readProjectTokens,
}))

import { archiveProject, type ArchiveManifest, archiveWallets, verifyArchive } from "./archive.js"
import { blockKey, cidText } from "./car.js"
import { Breaker, NOT_TRIED, retryThrottled } from "./download.js"

const CONTRACT = "KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE"
const LARGE = `const noise = "${"x".repeat(20_000)}"`

interface Node {
  cid: Uint8Array
  bytes: Uint8Array
  children: Node[]
}

const bytes = (...parts: (number | Uint8Array)[]) =>
  Uint8Array.from(parts.flatMap(part => (typeof part === "number" ? [part] : [...part])))

function varint(value: number): Uint8Array {
  const output: number[] = []
  for (; value > 127; value = Math.floor(value / 128)) output.push((value % 128) | 128)
  return Uint8Array.from([...output, value])
}

const sha = (content: Uint8Array) => createHash("sha256").update(content).digest()
const field = (number: number, content: Uint8Array) =>
  bytes((number << 3) | 2, varint(content.length), content)

function file(text: string): Node {
  const content = new TextEncoder().encode(text)
  return { cid: bytes(1, 0x55, 0x12, 0x20, sha(content)), bytes: content, children: [] }
}

function folder(files: Record<string, string>): Node {
  const entries = Object.entries(files).map(([name, text]) => ({ name, node: file(text) }))
  const links = entries.map(({ name, node }) =>
    field(2, bytes(field(1, node.cid), field(2, new TextEncoder().encode(name)))),
  )
  const content = bytes(...links, field(1, Uint8Array.from([8, 1])))
  return {
    cid: bytes(1, 0x70, 0x12, 0x20, sha(content)),
    bytes: content,
    children: entries.map(({ node }) => node),
  }
}

function car(node: Node): Uint8Array {
  const all = [node, ...node.children]
  return bytes(
    1,
    0,
    ...all.map(item => bytes(varint(item.cid.length + item.bytes.length), item.cid, item.bytes)),
  )
}

/** A gateway that serves the given content and records what was asked for. */
function gateway(...nodes: Node[]) {
  const content = new Map(
    nodes.flatMap(node => [node, ...node.children]).map(node => [cidText(node.cid), node]),
  )
  const requests: string[] = []
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const [, cid, format] = /\/ipfs\/(.+)\?format=(.+)$/.exec(String(input))!
    requests.push(`${format} ${cid}`)
    const node = content.get(cid!)
    if (!node) return new Response("", { status: 404 })
    return new Response(Uint8Array.from(format === "car" ? car(node) : node.bytes), {
      headers: { "content-type": `application/vnd.ipld.${format}` },
    })
  })
  return { fetcher: fetcher as unknown as typeof fetch, requests }
}

function token(id: number, node: Node, more: Partial<WhitehashToken> = {}): WhitehashToken {
  const uri = `ipfs://${cidText(node.cid)}`
  return {
    chain: "tezos:mainnet",
    contract: CONTRACT,
    tokenId: String(id),
    name: `Scale #${id}`,
    description: null,
    iterationHash: `oo${id}`,
    artifactUri: `${uri}/?fxhash=oo${id}`,
    generatorUri: uri,
    displayUri: null,
    thumbnailUri: null,
    attributes: [],
    assigned: true,
    metadataUri: null,
    raw: { name: `Scale #${id}` },
    ...more,
  }
}

const shared = folder({ "index.html": `<script src="main.js"></script>`, "main.js": LARGE })
const other = folder({ "index.html": "<h1>Other</h1>" })

let root: string
let messages: string[]

beforeEach(async () => {
  root = join(await mkdtemp(join(tmpdir(), "whitehash-write-test-")), "archive")
  messages = []
})

afterEach(async () => {
  vi.resetAllMocks()
  await rm(join(root, ".."), { recursive: true, force: true })
})

const common = (fetcher: typeof fetch) => ({
  outDir: root,
  gateways: ["https://gateway.invalid"],
  fetch: fetcher,
  onProgress: (message: string) => void messages.push(message),
})

function wallet(tokens: WhitehashToken[], fetcher: typeof fetch): Promise<ArchiveManifest> {
  mocks.getWalletTokens.mockResolvedValue(tokens)
  return archiveWallets({ addresses: ["tz1abc"], ...common(fetcher) })
}

const tokenDir = (id: number) => join(root, "tezos:mainnet", CONTRACT, String(id))
const ids = (manifest: ArchiveManifest) => manifest.tokens.map(item => item.tokenId)

describe("skipping tokens", () => {
  const remote = folder({ "index.html": `<script src="https://cdn.example/p5.js"></script>` })
  const tokens = [
    token(1, shared),
    token(2, other),
    token(3, remote),
    token(4, shared, { generatorUri: null, artifactUri: null }),
    token(5, shared, { generatorUri: `ipfs://${cidText(shared.cid)}/../../outside.html` }),
    token(6, shared, {
      assigned: false,
      generatorUri: null,
      artifactUri: `ipfs://${cidText(other.cid)}`,
    }),
    token(7, shared),
    token(8, shared, {
      raw: null,
      recoveredFrom: "contract",
      generatorUnread: true,
      generatorUri: null,
      artifactUri: null,
    }),
  ]

  it("saves the others and records what is missing and why", async () => {
    const manifest = await wallet(tokens, gateway(shared, remote).fetcher)
    expect(ids(manifest)).toEqual(["1", "7"])
    expect(manifest.incomplete?.skipped.map(item => [item.tokenId, item.kind])).toEqual([
      ["2", "failed"],
      ["3", "refused"],
      ["4", "unavailable"],
      ["5", "refused"],
      ["6", "unavailable"],
      ["8", "failed"],
    ])
    await expect(verifyArchive(root)).resolves.toMatchObject({
      tokens: 2,
      incomplete: { skipped: { length: 6 } },
    })
    await expect(readFile(join(root, "index.html"), "utf8")).resolves.toContain("is incomplete")
    expect((await readdir(join(tokenDir(1), ".."))).sort()).toEqual(["1", "7"])
  })

  it("accepts a link to a website, but nothing that loads from one", async () => {
    const link = `<a class="x" href="https://artist.example">statement</a>`
    const pages = [
      link,
      `${link}<link href="https://artist.example">`,
      `<a href="https://artist.example" style="background:url(https://artist.example/x)">x</a>`,
    ].map(html => folder({ "index.html": html }))
    const manifest = await wallet(
      pages.map((page, index) => token(index + 1, page)),
      gateway(...pages).fetcher,
    )
    expect(ids(manifest)).toEqual(["1"])
  })

  it("retries only what is missing when it runs again", async () => {
    await wallet(tokens.slice(0, 2), gateway(shared).fetcher)
    const saved = await stat(join(tokenDir(1), "integrity.json"))
    const again = gateway(shared, other)
    const manifest = await wallet(tokens.slice(0, 2), again.fetcher)
    expect(again.requests).toEqual([`car ${cidText(other.cid)}`])
    expect(ids(manifest)).toEqual(["1", "2"])
    expect(manifest).not.toHaveProperty("incomplete")
    expect((await stat(join(tokenDir(1), "integrity.json"))).mtimeMs).toBe(saved.mtimeMs)
  })

  it("fails without leaving an archive when nothing could be saved", async () => {
    await expect(wallet(tokens.slice(1, 3), gateway().fetcher)).rejects.toThrow(
      "No artwork could be saved",
    )
    await expect(readdir(root)).resolves.toEqual([])
  })

  it("keeps saved tokens of a chain that could not be read this time", async () => {
    const base = token(9, shared, { chain: "eip155:8453" })
    await wallet([token(1, shared), base], gateway(shared).fetcher)
    mocks.getWalletTokens.mockImplementation(async (_address, { onProgress }) => {
      onProgress({ chain: "eip155:8453", phase: "discover", message: "down", error: "down" })
      return [token(1, shared)]
    })
    const manifest = await archiveWallets({ addresses: ["tz1abc"], ...common(gateway().fetcher) })
    expect(ids(manifest)).toEqual(["1", "9"])
    expect(manifest.incomplete?.warnings).toHaveLength(1)
  })
})

describe("resuming", () => {
  const tokens = [token(1, shared), token(2, other), token(3, shared)]

  /** Stop as if the disk filled up when the given token begins. */
  async function interruptAt(id: number): Promise<void> {
    mocks.getWalletTokens.mockResolvedValue(tokens)
    const full = Object.assign(new Error("no space left"), { code: "ENOSPC" })
    const run = archiveWallets({
      addresses: ["tz1abc"],
      ...common(gateway(shared, other).fetcher),
      onProgress: message => {
        if (message.endsWith(`Scale #${id}`)) throw full
      },
    })
    await expect(run).rejects.toThrow("Run the same command again")
  }

  it("continues an interrupted run and never calls it verified", async () => {
    await interruptAt(2)
    await expect(verifyArchive(root)).rejects.toThrow("not finished")
    // Other processes can take over, although this one is still running.
    expect(await readdir(join(root, ".whitehash-unfinished"))).not.toContain("process")
    // As after a crash in the middle of a write.
    await appendFile(join(root, ".whitehash-unfinished", "saved.jsonl"), `{"path":"tez`)
    const again = gateway(shared, other)
    const manifest = await wallet(tokens, again.fetcher)
    expect(again.requests).toEqual([`car ${cidText(other.cid)}`])
    expect(ids(manifest)).toEqual(["1", "2", "3"])
    expect((await verifyArchive(root)).incomplete).toBeUndefined()
    expect(await readdir(root)).not.toContain(".whitehash-unfinished")
  })

  it("does not trust a token folder that was not finished", async () => {
    await interruptAt(3)
    await rm(join(tokenDir(1), "integrity.json"))
    await writeFile(join(tokenDir(2), "artifact", "index.html"), "<h1>Oth")
    const again = gateway(shared, other)
    await wallet(tokens, again.fetcher)
    expect(again.requests).toHaveLength(2)
    await expect(readFile(join(tokenDir(2), "artifact", "index.html"), "utf8")).resolves.toBe(
      "<h1>Other</h1>",
    )
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 3 })
  })

  it("drops a damaged token that cannot be downloaded again", async () => {
    await wallet(tokens, gateway(shared, other).fetcher)
    await writeFile(join(tokenDir(2), "metadata.json"), "{}")
    const manifest = await wallet(tokens, gateway().fetcher)
    expect(ids(manifest)).toEqual(["1", "3"])
    expect(manifest.incomplete?.skipped).toMatchObject([{ tokenId: "2", kind: "failed" }])
  })

  it("keeps a good copy when the token can no longer be read or updated", async () => {
    await wallet(tokens.slice(0, 2), gateway(shared, other).fetcher)
    const manifest = await wallet(
      [
        token(1, shared, { raw: null, assigned: false, generatorUri: null, artifactUri: null }),
        token(2, folder({ "index.html": "new" })),
      ],
      gateway().fetcher,
    )
    expect(ids(manifest)).toEqual(["1", "2"])
    expect(manifest.incomplete).toMatchObject({ skipped: [], warnings: { length: 1 } })
    expect(manifest.incomplete?.warnings[0]).toContain("only its earlier version is saved")
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 2 })
  })

  it("keeps files of the person's own", async () => {
    await wallet(tokens.slice(0, 1), gateway(shared).fetcher)
    await writeFile(join(tokenDir(1), "notes.txt"), "mine")
    await wallet(tokens.slice(0, 1), gateway(shared).fetcher)
    await expect(readFile(join(tokenDir(1), "notes.txt"), "utf8")).resolves.toBe("mine")
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 1 })
  })

  it("asks again only for previews that did not load", async () => {
    const withPreviews = token(1, shared, {
      thumbnailUri: "ipfs://thumb",
      displayUri: "ipfs://display",
    })
    mocks.fetchUri.mockImplementation(async (uri: string) => {
      if (uri.endsWith("display")) throw new Error("HTTP 404")
      return new Response("thumb", { headers: { "content-type": "image/png" } })
    })
    const first = await wallet([withPreviews], gateway(shared).fetcher)
    expect(first.tokens[0]?.missingPreviews).toEqual(["display"])
    expect(first).not.toHaveProperty("incomplete")

    mocks.fetchUri.mockReset()
    mocks.fetchUri.mockImplementation(async () => new Response("display"))
    const second = await wallet([withPreviews], gateway(shared).fetcher)
    expect(mocks.fetchUri.mock.calls.map(call => call[0])).toEqual(["ipfs://display"])
    expect(second.tokens[0]).not.toHaveProperty("missingPreviews")
    await expect(readFile(join(tokenDir(1), "thumbnail.png"), "utf8")).resolves.toBe("thumb")
  })
})

describe("keeping what earlier runs saved", () => {
  const a = token(1, shared)
  const b = token(2, other)

  it("leaves a finished archive finished when a later run saves nothing", async () => {
    await wallet([a], gateway(shared).fetcher)
    await expect(wallet([b], gateway().fetcher)).rejects.toThrow()
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 1 })
  })

  it("keeps an artwork when files were added to its folder and its source is gone", async () => {
    await wallet([a, b], gateway(shared, other).fetcher)
    await writeFile(join(tokenDir(1), ".DS_Store"), "finder")
    await writeFile(join(tokenDir(2), "notes.txt"), "mine")
    await symlink("notes.txt", join(tokenDir(2), "link"))
    const manifest = await wallet([a, b], gateway().fetcher)
    expect(ids(manifest)).toEqual(["1", "2"])
    await writeFile(join(tokenDir(2), "notes.txt"), "edited")
    expect(ids(await wallet([a, b], gateway().fetcher))).toEqual(["1", "2"])
    await rm(join(tokenDir(2), "notes.txt"))
    expect(ids(await wallet([a, b], gateway().fetcher))).toEqual(["1", "2"])
    // Finder rewrites its file at any time.
    await writeFile(join(tokenDir(1), ".DS_Store"), "changed")
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 2 })
  })

  it("recognizes saved artworks that the manifest no longer lists", async () => {
    await wallet([a, b], gateway(shared, other).fetcher)
    await wallet([b], gateway().fetcher)
    expect(ids(await wallet([a, b], gateway().fetcher))).toEqual(["1", "2"])
    await wallet([b], gateway().fetcher)
    // Neither altered code nor a record that no longer mentions it is accepted.
    await writeFile(join(tokenDir(1), "artifact", "main.js"), "broken")
    await writeFile(join(tokenDir(1), "integrity.json"), "{}")
    expect(ids(await wallet([a, b], gateway().fetcher))).toEqual(["2"])
  })

  it("keeps an earlier preview when its token changed and the image is gone", async () => {
    const before = token(1, shared, { thumbnailUri: "ipfs://thumb" })
    mocks.fetchUri.mockImplementation(
      async () => new Response("thumb", { headers: { "content-type": "image/png" } }),
    )
    await wallet([before], gateway(shared).fetcher)
    mocks.fetchUri.mockRejectedValue(new Error("HTTP 404"))
    const manifest = await wallet([{ ...before, raw: { name: "New" } }], gateway(shared).fetcher)
    expect(manifest.tokens[0]?.missingPreviews).toEqual(["thumbnail"])
    await expect(readFile(join(tokenDir(1), "thumbnail.png"), "utf8")).resolves.toBe("thumb")
    await expect(readFile(join(tokenDir(1), "metadata.json"), "utf8")).resolves.toContain("New")
  })

  it("does not download the code again just because a preview is missing", async () => {
    const plain = token(1, shared, { thumbnailUri: "ipfs://thumb" })
    mocks.fetchUri.mockRejectedValue(new Error("HTTP 404"))
    await wallet([plain], gateway(shared).fetcher)
    const again = gateway(shared)
    await wallet([plain], again.fetcher)
    mocks.fetchUri.mockResolvedValue(new Response("thumb"))
    const manifest = await wallet([plain], again.fetcher)
    expect(again.requests).toEqual([])
    expect(manifest.tokens[0]).not.toHaveProperty("missingPreviews")
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 1 })
  })

  it("does not take another data source for a change", async () => {
    await wallet([token(1, shared, { metadataUri: "ipfs://meta" })], gateway(shared).fetcher)
    const manifest = await wallet([a], gateway().fetcher)
    expect(ids(manifest)).toEqual(["1"])
    expect(manifest).not.toHaveProperty("incomplete")
  })

  it("first tries what an earlier run left untried", async () => {
    const nodes = [1, 2, 3].map(id => folder({ "index.html": `${id}` }))
    const tokens = nodes.map((node, index) => token(index + 1, node))
    await wallet([...tokens, token(4, shared)], gateway(shared).fetcher)
    const path = join(root, "manifest.json")
    const manifest = JSON.parse(await readFile(path, "utf8"))
    manifest.incomplete.skipped[2].reason = NOT_TRIED
    await writeFile(path, JSON.stringify(manifest))
    const again = gateway()
    await wallet([...tokens, token(4, shared)], again.fetcher)
    expect(again.requests).toEqual([2, 0, 1].map(index => `car ${cidText(nodes[index]!.cid)}`))
  })

  it("does not write while another run does, or through a symbolic link", async () => {
    await mkdir(join(root, ".whitehash-unfinished"), { recursive: true })
    const lock = join(root, ".whitehash-unfinished", "process")
    await writeFile(lock, String(process.ppid))
    await expect(wallet([a], gateway(shared).fetcher)).rejects.toThrow("Another run")
    await writeFile(lock, "99999999")
    const first = wallet([a], gateway(shared).fetcher)
    await expect(wallet([a], gateway(shared).fetcher)).rejects.toThrow("Another run")
    await first
    await wallet([a], gateway(shared).fetcher)

    const elsewhere = join(root, "..", "elsewhere")
    await rename(tokenDir(1), elsewhere)
    await symlink(elsewhere, tokenDir(1))
    await writeFile(join(elsewhere, "metadata.json"), "{}")
    await expect(wallet([a], gateway(shared).fetcher)).rejects.toThrow("symbolic link")
    expect(await readdir(elsewhere)).toContain("artifact")
  })

  it("keeps control characters of artworks out of the output", async () => {
    const hostile = folder({ "index.html": `<script src="https://x/\u001b[2J"></script>` })
    await wallet([a, token(2, hostile, { name: "\u001b[2Jx" })], gateway(shared, hostile).fetcher)
    expect(messages.join("")).not.toContain("\u001b")
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 1 })
  })
})

describe("project archives", () => {
  const project = (tokens: WhitehashToken[], fetcher: typeof fetch, limit?: number) => {
    mocks.readProjectTokens.mockResolvedValue({
      name: "Scale",
      minted: 4,
      tokens,
      unread: [{ contract: CONTRACT, tokenId: "4" }],
    })
    return archiveProject({ project: "v3:7", chain: "tezos:mainnet", limit, ...common(fetcher) })
  }
  const tokens = [token(1, shared), token(2, shared), token(3, shared)]

  it("downloads and stores shared code once, and names unread iterations", async () => {
    const source = gateway(shared)
    const manifest = await project(tokens, source.fetcher)
    expect(source.requests).toHaveLength(1)
    expect(await readdir(join(root, "generators"))).toHaveLength(1)
    expect(await readdir(tokenDir(1))).not.toContain("artifact")
    const wrapper = await readFile(join(tokenDir(2), "index.html"), "utf8")
    const source2 = /src="([^"?]+)\?fxhash=oo2"/.exec(wrapper)![1]!
    await expect(readFile(join(tokenDir(2), source2), "utf8")).resolves.toContain("main.js")
    expect(manifest.project).toMatchObject({ id: "v3:7", name: "Scale", minted: 4 })
    await expect(verifyArchive(root)).resolves.toMatchObject({
      tokens: 3,
      incomplete: { skipped: [{ tokenId: "4", kind: "failed" }] },
    })
  })

  it("adds to a folder that already holds one of its iterations", async () => {
    await wallet(tokens.slice(0, 1), gateway(shared).fetcher)
    expect(ids(await project(tokens, gateway(shared).fetcher))).toEqual(["1", "2", "3"])
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 3 })
  })

  it("keeps a saved iteration that cannot be read this time", async () => {
    await project([...tokens, token(4, shared)], gateway(shared).fetcher)
    const manifest = await project(tokens, gateway().fetcher)
    expect(ids(manifest)).toEqual(["1", "2", "3", "4"])
    expect(manifest).not.toHaveProperty("incomplete")
  })

  it("notices damaged shared code, and downloads just that again", async () => {
    const manifest = await project(tokens, gateway(shared).fetcher)
    await writeFile(join(root, manifest.tokens[0]!.generator!, "artifact", "main.js"), "broken")
    await expect(verifyArchive(root)).rejects.toThrow("artifact/main.js")
    const again = gateway(shared)
    expect(ids(await project(tokens, again.fetcher))).toEqual(["1", "2", "3"])
    expect(again.requests).toHaveLength(1)
    await expect(verifyArchive(root)).resolves.toMatchObject({ tokens: 3 })
  })

  it("does not present a limited run as the whole project", async () => {
    const manifest = await project(tokens, gateway(shared).fetcher, 2)
    expect(manifest.incomplete?.limited).toEqual({ requested: 2, found: 4 })
    // One that is not reached leaves nothing out, so the unread iteration is named.
    const all = await project(tokens, gateway(shared).fetcher, 9)
    expect(all.incomplete).toMatchObject({ skipped: [{ tokenId: "4" }] })
    expect(all.incomplete).not.toHaveProperty("limited")
  })

  it("downloads only the differing page of early Tezos tokens", async () => {
    const early = [1, 2].map(id =>
      folder({ "index.html": `<script src="main.js"></script>${id}`, "main.js": LARGE }),
    )
    const source = gateway(...early)
    const own = early.map((node, index) =>
      token(index + 1, node, {
        generatorUri: null,
        artifactUri: `ipfs://${cidText(node.cid)}`,
      }),
    )
    const manifest = await project(own, source.fetcher)
    expect(source.requests).toEqual([
      `car ${cidText(early[0]!.cid)}`,
      `raw ${cidText(early[1]!.cid)}`,
      `car ${cidText(early[1]!.children[0]!.cid)}`,
    ])
    for (const [index, item] of manifest.tokens.entries()) {
      const artifact = join(root, item.generator!, "artifact")
      await expect(readFile(join(artifact, "main.js"), "utf8")).resolves.toBe(LARGE)
      await expect(readFile(join(artifact, "index.html"), "utf8")).resolves.toMatch(
        new RegExp(`${index + 1}$`),
      )
    }
  })
})

describe("slow and busy sources", () => {
  it("waits and retries only when asked to slow down", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("HTTP 429")).mockResolvedValue("ok")
    await expect(retryThrottled(read, [0, 0])).resolves.toBe("ok")
    const lost = vi.fn().mockRejectedValue(new Error("HTTP 404"))
    await expect(retryThrottled(lost, [0, 0])).rejects.toThrow("404")
    expect(lost).toHaveBeenCalledOnce()
  })

  it("pauses after slow failures in a row, and resumes when a later try works", async () => {
    let now = 0
    const breaker = new Breaker(
      () => new Error("paused"),
      () => now,
    )
    const fail = (duration: number) =>
      breaker.run(async () => {
        now += duration
        throw new Error("down")
      })
    for (let i = 0; i < 20; i += 1) await expect(fail(1)).rejects.toThrow("down")
    for (let i = 0; i < 5; i += 1) await expect(fail(30_000)).rejects.toThrow("down")
    for (let i = 0; i < 9; i += 1) await expect(fail(1)).rejects.toThrow("paused")
    const idle = vi.fn(async (_idleMs: number) => "ok")
    await expect(breaker.run(idle)).resolves.toBe("ok")
    expect(idle).toHaveBeenCalledWith(10_000)
    await expect(breaker.run(idle)).resolves.toBe("ok")
    expect(idle).toHaveBeenLastCalledWith(30_000)
  })

  it("tests optional images less often the longer they fail", async () => {
    let now = 0
    const pause = { failures: 1, spared: 1, maxSpared: 3 }
    const breaker = new Breaker(
      () => new Error("paused"),
      () => now,
      pause,
    )
    let tried = ""
    for (let i = 0; i < 14; i += 1) {
      const error = await breaker
        .run(async () => {
          now += 30_000
          throw new Error("down")
        })
        .catch((cause: Error) => cause.message)
      tried += error === "down" ? "x" : "."
    }
    expect(tried).toBe("x.x..x...x...x")
  })
})

it("writes CIDs the way gateways expect them", () => {
  const cid = "QmQtaLb8fC7DUebFLTbkj3p7ByVVDxtRu7Na56dyo5BgM9"
  const node = folder({ "index.html": "x" })
  expect(cidText(node.cid)).toMatch(/^bafybei[a-z2-7]{52}$/)
  expect(blockKey(node.cid)).toHaveLength(72)
  expect(cidText(Uint8Array.from(Buffer.from(base58(cid), "hex")))).toBe(cid)
})

function base58(value: string): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
  return [...value]
    .reduce((number, char) => number * 58n + BigInt(alphabet.indexOf(char)), 0n)
    .toString(16)
}

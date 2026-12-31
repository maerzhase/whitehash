import type { PublicClient } from "viem"
import { describe, expect, it, vi } from "vitest"
import { listEvmOnchfsFiles } from "./onchfs.js"
import type { ChainReaderConfig } from "./types.js"

const config: ChainReaderConfig = { resolver: { ipfsGateways: [], onchfs: null } }
const id = (value: string) => `0x${value.repeat(64)}`
const file = { inodeType: 1, directory: { filenames: [], fileChecksums: [] } }
const directory = (entries: Record<string, string>) => ({
  inodeType: 0,
  directory: { filenames: Object.keys(entries), fileChecksums: Object.values(entries) },
})

function clientFor(inodes: Record<string, unknown>): PublicClient {
  return {
    readContract: vi.fn(async ({ args }: { args: [string] }) => [args[0], inodes[args[0]]]),
  } as unknown as PublicClient
}

describe("listEvmOnchfsFiles", () => {
  it("walks nested directories", async () => {
    const client = clientFor({
      [id("a")]: directory({ "index.html": id("b"), assets: id("c") }),
      [id("b")]: file,
      [id("c")]: directory({ "nca.png": id("d") }),
      [id("d")]: file,
    })
    await expect(listEvmOnchfsFiles("eip155:1", "a".repeat(64), config, client)).resolves.toEqual([
      "index.html",
      "assets/nca.png",
    ])
  })

  it("reports a root that is itself a file", async () => {
    const client = clientFor({ [id("b")]: file })
    await expect(listEvmOnchfsFiles("eip155:1", "b".repeat(64), config, client)).resolves.toEqual([
      "",
    ])
  })
})

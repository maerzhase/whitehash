import { readFileSync } from "node:fs"
import type { PublicClient } from "viem"
import { describe, expect, it, vi } from "vitest"
import { EVM_NETWORKS } from "../src/networks.js"
import type { EvmSnapshot } from "../src/types.js"
import {
  blockWindows,
  type EvmChain,
  mergeCollections,
  refreshSnapshot,
  scanWindows,
  snapshotProblems,
} from "./snapshot.js"

const CHAIN = "eip155:84532"
const { deployBlock } = EVM_NETWORKS[CHAIN]
const A = "0x1111111111111111111111111111111111111111"
const B = "0x2222222222222222222222222222222222222222"
const entry = (address: string, createdAtBlock: number) => ({
  address,
  projectId: "1",
  createdAtBlock,
})

/** A provider with the given collections whose head is `blocks` past deployment. */
function fakeClient(
  deployed: ReturnType<typeof entry>[],
  blocks: number,
  scannedSecondsAgo = 0,
): PublicClient {
  return {
    getBlockNumber: async () => BigInt(deployBlock + blocks),
    getBlock: async () => ({
      timestamp: BigInt(Math.floor(Date.now() / 1_000) - scannedSecondsAgo),
    }),
    getLogs: vi.fn(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) =>
      deployed
        .filter(item => item.createdAtBlock >= fromBlock && item.createdAtBlock <= toBlock)
        .map(item => ({
          args: { _projectId: 1n, _genArtToken: item.address },
          blockNumber: BigInt(item.createdAtBlock),
        })),
    ),
  } as unknown as PublicClient
}

const snapshot = (
  collections: ReturnType<typeof entry>[],
  lastScannedBlock: number,
): EvmSnapshot => ({ chainId: CHAIN, lastScannedBlock, collections })

describe("committed snapshots", () => {
  it.each(Object.keys(EVM_NETWORKS) as EvmChain[])("%s is populated and complete", chain => {
    const file = new URL(`../snapshots/${chain.replace(":", "-")}.json`, import.meta.url)
    const committed = JSON.parse(readFileSync(file, "utf8")) as EvmSnapshot
    expect(committed.chainId).toBe(chain)
    expect(snapshotProblems(committed)).toEqual([])
  })
})

describe("snapshot scanning", () => {
  it("covers every block exactly once", () => {
    expect(blockWindows(10, 20, 5)).toEqual([
      [10, 14],
      [15, 19],
      [20, 20],
    ])
  })

  it("fails the whole scan when one range cannot be read", async () => {
    const read = async (from: number) => {
      if (from === 5) throw new Error("range refused")
      return []
    }
    await expect(scanWindows(blockWindows(0, 9, 5), 1_000, read)).rejects.toThrow("range refused")
  })

  it("merges without duplicates in creation order", () => {
    expect(mergeCollections([entry(B, 9)], [entry(A, 3), entry(B, 9)])).toEqual([
      entry(A, 3),
      entry(B, 9),
    ])
  })
})

describe("refreshSnapshot", () => {
  it("rescans from the deployment when the previous snapshot is empty", async () => {
    const client = fakeClient([entry(A, deployBlock)], 1_000)
    const refreshed = await refreshSnapshot(
      CHAIN,
      snapshot([], deployBlock + 500),
      undefined,
      client,
    )
    expect(refreshed?.collections).toEqual([entry(A, deployBlock)])
    expect(refreshed?.lastScannedBlock).toBe(deployBlock + 700)
  })

  it("adds new collections and keeps the known ones", async () => {
    const client = fakeClient([entry(A, deployBlock), entry(B, deployBlock + 600)], 1_000)
    const refreshed = await refreshSnapshot(
      CHAIN,
      snapshot([entry(A, deployBlock)], deployBlock + 500),
      undefined,
      client,
    )
    expect(refreshed?.collections.map(item => item.address)).toEqual([A, B])
  })

  it("rejects an empty scan instead of writing it", async () => {
    await expect(
      refreshSnapshot(CHAIN, snapshot([], deployBlock), undefined, fakeClient([], 1_000)),
    ).rejects.toThrow("no collections")
  })

  it("rejects a provider that silently dropped old logs", async () => {
    await expect(
      refreshSnapshot(
        CHAIN,
        snapshot([entry(A, deployBlock)], deployBlock + 500),
        undefined,
        fakeClient([], 1_000),
      ),
    ).rejects.toThrow("no longer returns")
  })

  it("rewrites an unchanged snapshot only once it is old", async () => {
    const previous = snapshot([entry(A, deployBlock)], deployBlock + 500)
    const day = 24 * 60 * 60
    const run = (age: number) =>
      refreshSnapshot(CHAIN, previous, undefined, fakeClient([entry(A, deployBlock)], 1_000, age))
    expect(await run(7 * day)).toBeNull()
    expect((await run(31 * day))?.lastScannedBlock).toBe(deployBlock + 700)
  })
})

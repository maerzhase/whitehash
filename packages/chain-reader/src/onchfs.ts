import { type Address, type Hex, type PublicClient, parseAbi } from "viem"
import { makeEvmPublicClient } from "./evm.js"
import type { ChainId, ChainReaderConfig } from "./types.js"

type EvmChain = Extract<ChainId, `eip155:${string}`>

/** Canonical onchfs file-system deployments, as published by onchfs-js. */
const ONCHFS_FILE_SYSTEMS: Record<EvmChain, Address> = {
  "eip155:1": "0x9e0f2864c6f125bbf599df6ca6e6c3774c5b2e04",
  "eip155:11155111": "0x4f555d39e89f6d768f75831d610b3940fa94c6b1",
  "eip155:8453": "0x2983008f292a43f208bba0275afd7e9b3d39af3b",
  "eip155:84532": "0x3fb48e03291b2490f939c961a1ad088437129f71",
}

const DIRECTORY = 0
const MAX_DEPTH = 32

const fileSystemAbi = parseAbi([
  "struct File { bytes metadata; bytes32[] chunkChecksums; }",
  "struct Directory { string[] filenames; bytes32[] fileChecksums; }",
  "struct Inode { uint8 inodeType; File file; Directory directory; }",
  "function getInodeAt(bytes32 checksum, string[] pathSegments) view returns (bytes32, Inode)",
])

/**
 * List every file below an onchfs root on Ethereum or Base by walking its
 * on-chain directories. Returns `[""]` when the root is itself a file.
 *
 * Reading the directory is the only complete source: artwork code can build
 * asset paths at runtime, where scanning it for references misses them.
 */
export async function listEvmOnchfsFiles(
  chain: EvmChain,
  root: string,
  config: ChainReaderConfig,
  publicClient?: PublicClient,
): Promise<string[]> {
  const client = publicClient ?? makeEvmPublicClient(chain, config)
  const files: string[] = []
  const visit = async (checksum: Hex, path: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw new Error(`onchfs directory ${root} is nested too deeply`)
    const [, inode] = await client.readContract({
      address: ONCHFS_FILE_SYSTEMS[chain],
      abi: fileSystemAbi,
      functionName: "getInodeAt",
      args: [checksum, []],
    })
    if (inode.inodeType !== DIRECTORY) {
      files.push(path)
      return
    }
    for (const [index, name] of inode.directory.filenames.entries()) {
      await visit(inode.directory.fileChecksums[index]!, path ? `${path}/${name}` : name, depth + 1)
    }
  }
  await visit(`0x${root.replace(/^0x/, "")}`, "", 0)
  return files
}

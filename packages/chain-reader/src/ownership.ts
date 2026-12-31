/**
 * EVM ownership from current contract state, without logs or an indexer.
 *
 * Both fxhash factories number their projects and expose each address, and
 * every token contract answers `balanceOf`. That needs only `eth_call` at the
 * head, which every keyless RPC serves, whereas historical `eth_getLogs` is
 * refused or capped by most of them.
 *
 * FxGenArt721 cannot list an owner's token ids, so for the collections an
 * address holds, a small program runs `ownerOf` over the id range inside one
 * `eth_call`. Open form contracts are ERC721Enumerable and are asked directly.
 */
import {
  type Address,
  BaseError,
  getAddress,
  type Hex,
  HttpRequestError,
  type PublicClient,
  TimeoutError,
} from "viem"
import { genArtAbi, issuerFactoryAbi, openFormFactoryAbi, openFormTokenAbi } from "./abis.js"
import { type MulticallResult, throwIfNotAnswered } from "./multicall.js"
import { EVM_NETWORKS } from "./networks.js"
import type { ChainId } from "./types.js"

type EvmChain = Extract<ChainId, `eip155:${string}`>

/** Reads per `eth_call`. Far below the gas and size limits of public RPCs. */
const READS_PER_CALL = 500
/** `ownerOf` checks per `eth_call`, about half of a 50M gas cap. */
const IDS_PER_SCAN = 5_000
const RANGES_PER_SCAN = 150
/** Below this, a rejected scan is a real failure rather than an RPC limit. */
const MIN_IDS_PER_SCAN = 250
const SCAN_CONCURRENCY = 4
/** Any nonzero address will do: ERC-721 rejects a balance query for zero. */
const PROBE_HOLDER: Address = "0x000000000000000000000000000000000000dEaD"

export interface FxhashCollections {
  /** FxGenArt721 contracts, in project order. */
  editions: Address[]
  /** Open form contracts, in project order. */
  openForm: Address[]
}

export interface OwnedToken {
  contract: Address
  tokenId: string
}

/** An inclusive range of token ids on one contract. */
export interface IdRange {
  contract: Address
  from: number
  to: number
}

type MulticallContracts = Parameters<PublicClient["multicall"]>[0]["contracts"]

/** Multicall that rejects when any read fails, one request per batch. */
async function readAll<T>(
  client: PublicClient,
  chain: EvmChain,
  contracts: readonly unknown[],
): Promise<T[]> {
  const output: T[] = []
  for (let offset = 0; offset < contracts.length; offset += READS_PER_CALL) {
    const results = await client.multicall({
      allowFailure: false,
      batchSize: 0,
      multicallAddress: EVM_NETWORKS[chain].multicall3,
      contracts: contracts.slice(offset, offset + READS_PER_CALL) as MulticallContracts,
    })
    output.push(...(results as T[]))
  }
  return output
}

function projectIds(count: bigint): bigint[] {
  return Array.from({ length: Number(count) }, (_, index) => BigInt(index + 1))
}

/** Every fxhash collection on a chain, read from the factories themselves. */
export async function readFxhashCollections(
  client: PublicClient,
  chain: EvmChain,
): Promise<FxhashCollections> {
  const { issuerFactory, openFormFactory } = EVM_NETWORKS[chain]
  const [editionCount = 0n, openFormCount = 0n] = await readAll<bigint>(client, chain, [
    { address: issuerFactory, abi: issuerFactoryAbi, functionName: "projectId" },
    ...(openFormFactory
      ? [{ address: openFormFactory, abi: openFormFactoryAbi, functionName: "projectId" }]
      : []),
  ])
  const addresses = await readAll<Address>(client, chain, [
    ...projectIds(editionCount).map(id => ({
      address: issuerFactory,
      abi: issuerFactoryAbi,
      functionName: "projects",
      args: [id],
    })),
    ...projectIds(openFormCount).map(id => ({
      address: openFormFactory,
      abi: openFormFactoryAbi,
      functionName: "projects",
      args: [id],
    })),
  ])
  return {
    editions: addresses.slice(0, Number(editionCount)),
    openForm: addresses.slice(Number(editionCount)),
  }
}

const hex = (value: number | bigint, bytes: number): string =>
  value.toString(16).padStart(bytes * 2, "0")

/**
 * EVM init code that returns the ids in `ranges` owned by `owner`.
 *
 * Sent as the data of an `eth_call` without a recipient, so nothing is deployed
 * and no contract of ours has to exist. The result is 32-byte words: first the
 * number of ranges, then `rangeIndex << 32 | tokenId` for every match.
 */
export function encodeOwnerScan(owner: Address, ranges: readonly IdRange[]): Hex {
  const ownerHex = owner.slice(2).toLowerCase()
  // mem[0x00] ownerOf selector, mem[0x04] token id, mem[0x40] result, mem[0x60..] output
  let code = [
    "636352211e60e01b600052", // mem[0x00] = selector
    `63${hex(ranges.length, 4)}606052`, // output[0] = number of ranges
    "6080", // stack: end of output
  ].join("")
  ranges.forEach(({ contract, from, to }, index) => {
    const start = `63${hex(from, 4)}` // stack: end, id
    const loop = (code.length + start.length) / 2
    const beforeDone = `5b63${hex(to, 4)}811161` // loop: if (id > to) goto done
    const call = [
      "5780600452", // mem[0x04] = id
      "6000604052", // clear the result
      `602060406024600073${contract.slice(2).toLowerCase()}5afa`, // staticcall ownerOf
      `60405173${ownerHex}1416`, // succeeded && result == owner
      "1561", // if not, goto next
    ].join("")
    const store = [
      `578067${hex(BigInt(index) << 32n, 8)}178252`, // output = index << 32 | id
      "9060200190", // end += 32
    ].join("")
    const next = loop + (beforeDone.length + 4 + call.length + 4 + store.length) / 2
    const increment = `5b60010161${hex(loop, 2)}56` // next: id += 1, goto loop
    const done = next + increment.length / 2
    code += start + beforeDone + hex(done, 2) + call + hex(next, 2) + store + increment
    code += "5b50" // done: drop id
  })
  return `0x${code}606090036060f3` // return output
}

/** Split ranges into groups small enough for one scan each. */
export function packRanges(ranges: readonly IdRange[]): IdRange[][] {
  const groups: IdRange[][] = []
  let group: IdRange[] = []
  let room = IDS_PER_SCAN
  for (const { contract, from, to } of ranges) {
    for (let start = from; start <= to; ) {
      if (room === 0 || group.length === RANGES_PER_SCAN) {
        groups.push(group)
        group = []
        room = IDS_PER_SCAN
      }
      const end = Math.min(to, start + room - 1)
      group.push({ contract, from: start, to: end })
      room -= end - start + 1
      start = end + 1
    }
  }
  if (group.length > 0) groups.push(group)
  return groups
}

function halve(ranges: readonly IdRange[]): [IdRange[], IdRange[]] {
  if (ranges.length > 1) {
    const middle = ranges.length >> 1
    return [ranges.slice(0, middle), ranges.slice(middle)]
  }
  const { contract, from, to } = ranges[0]!
  const middle = Math.floor((from + to) / 2)
  return [[{ contract, from, to: middle }], [{ contract, from: middle + 1, to }]]
}

function isOutage(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false
  const cause = error.walk(item => item instanceof HttpRequestError || item instanceof TimeoutError)
  // Some RPCs answer a call that is too large with one of these statuses.
  const tooLarge =
    cause instanceof HttpRequestError && (cause.status === 400 || cause.status === 413)
  return cause !== null && !tooLarge
}

async function scanGroup(
  client: PublicClient,
  owner: Address,
  ranges: readonly IdRange[],
): Promise<OwnedToken[]> {
  let data: Hex | undefined
  try {
    ;({ data } = await client.call({ data: encodeOwnerScan(owner, ranges) }))
  } catch (error) {
    // Gas caps and the size limit on returned data differ between RPCs, and an
    // address holding hundreds of ids in one range can exceed the latter.
    const ids = ranges.reduce((sum, range) => sum + range.to - range.from + 1, 0)
    if (isOutage(error) || ids <= MIN_IDS_PER_SCAN) throw error
    const [left, right] = halve(ranges)
    return [...(await scanGroup(client, owner, left)), ...(await scanGroup(client, owner, right))]
  }
  const words = data?.slice(2).match(/.{64}/g) ?? []
  // Without this word an RPC that ignores such calls would look like "owns nothing".
  if (words.length === 0 || BigInt(`0x${words[0]}`) !== BigInt(ranges.length)) {
    throw new Error("The RPC did not run the ownership scan")
  }
  return words.slice(1).map(word => {
    const value = BigInt(`0x${word}`)
    return {
      contract: ranges[Number(value >> 32n)]!.contract,
      tokenId: (value & 0xffffffffn).toString(),
    }
  })
}

async function scanRanges(
  client: PublicClient,
  owner: Address,
  ranges: readonly IdRange[],
): Promise<OwnedToken[]> {
  const groups = packRanges(ranges)
  const results: OwnedToken[][] = []
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(SCAN_CONCURRENCY, groups.length) }, async () => {
      while (next < groups.length) {
        const index = next++
        results[index] = await scanGroup(client, owner, groups[index]!)
      }
    }),
  )
  return results.flat()
}

function balanceReads(owner: Address, contracts: readonly Address[]): unknown[] {
  return contracts.map(address => ({
    address,
    abi: genArtAbi,
    functionName: "balanceOf",
    args: [owner],
  }))
}

/**
 * List the tokens an address owns in the given collections. Rejects when a
 * balance cannot be matched to token ids, so a partial result is never silent.
 */
export async function readOwnedTokens(
  client: PublicClient,
  chain: EvmChain,
  owner: Address,
  collections: FxhashCollections,
): Promise<OwnedToken[]> {
  const { editions, openForm } = collections
  const balances = await readAll<bigint>(
    client,
    chain,
    balanceReads(owner, [...editions, ...openForm]),
  )
  const heldEditions = editions.filter((_, index) => balances[index]! > 0n)

  const enumerableReads = openForm.flatMap((address, index) =>
    Array.from({ length: Number(balances[editions.length + index]) }, (_, i) => ({
      address,
      abi: openFormTokenAbi,
      functionName: "tokenOfOwnerByIndex",
      args: [owner, BigInt(i)],
    })),
  )
  const openFormIds = await readAll<bigint>(client, chain, enumerableReads)
  const openFormTokens = openFormIds.map((id, index) => ({
    contract: enumerableReads[index]!.address,
    tokenId: id.toString(),
  }))
  if (heldEditions.length === 0) return openFormTokens

  const supplies = await readAll<bigint>(
    client,
    chain,
    heldEditions.map(address => ({ address, abi: genArtAbi, functionName: "totalSupply" })),
  )
  // Ids are handed out in order from 1, so the supply bounds them.
  const tokens = await scanRanges(
    client,
    owner,
    heldEditions.map((contract, index) => ({ contract, from: 0, to: Number(supplies[index]) })),
  )

  const countOf = (contract: Address) => tokens.filter(token => token.contract === contract).length
  const balanceOf = new Map(editions.map((address, index) => [address, Number(balances[index])]))
  const short = heldEditions.filter(contract => countOf(contract) < balanceOf.get(contract)!)
  if (short.length > 0) {
    // Burned ids would push later ones past the supply, and a token can move
    // while the scan runs. Look further, then compare with a fresh balance.
    tokens.push(
      ...(await scanRanges(
        client,
        owner,
        short.map(contract => {
          const from = Number(supplies[heldEditions.indexOf(contract)]) + 1
          return { contract, from, to: from + IDS_PER_SCAN - 1 }
        }),
      )),
    )
    const current = await readAll<bigint>(client, chain, balanceReads(owner, short))
    const missing = short.filter((contract, index) => countOf(contract) < Number(current[index]))
    if (missing.length > 0) {
      throw new Error(`Could not find every token ${owner} owns in ${missing.join(", ")}`)
    }
  }
  return [...tokens, ...openFormTokens]
}

/** Keep the listed collections that answer like a token contract. */
export async function readableCollections(
  client: PublicClient,
  chain: EvmChain,
  known: readonly { address: string }[],
): Promise<{ address: string }[]> {
  const readable: { address: string }[] = []
  for (let offset = 0; offset < known.length; offset += READS_PER_CALL) {
    const batch = known.slice(offset, offset + READS_PER_CALL)
    const results: readonly MulticallResult[] = await client.multicall({
      allowFailure: true,
      batchSize: 0,
      multicallAddress: EVM_NETWORKS[chain].multicall3,
      contracts: batch.flatMap(({ address }) => [
        { address, abi: genArtAbi, functionName: "totalSupply" },
        { address, abi: genArtAbi, functionName: "balanceOf", args: [PROBE_HOLDER] },
      ]) as MulticallContracts,
    })
    throwIfNotAnswered(results)
    readable.push(
      ...batch.filter((_, index) =>
        [results[index * 2], results[index * 2 + 1]].every(item => item?.status === "success"),
      ),
    )
  }
  return readable
}

/** Add collections the caller already knows, such as those of a custom snapshot. */
export function withKnownCollections(
  collections: FxhashCollections,
  known: readonly { address: string }[],
): FxhashCollections {
  const seen = new Set([...collections.editions, ...collections.openForm])
  const extra = known.map(({ address }) => getAddress(address)).filter(item => !seen.has(item))
  return { ...collections, editions: [...collections.editions, ...new Set(extra)] }
}

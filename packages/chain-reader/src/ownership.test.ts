import { type Address, getAddress, HttpRequestError, type Hex, type PublicClient } from "viem"
import { describe, expect, it, vi } from "vitest"
import { EVM_NETWORKS } from "./networks.js"
import {
  encodeOwnerScan,
  packRanges,
  readFxhashCollections,
  readableCollections,
  readOwnedTokens,
  withKnownCollections,
} from "./ownership.js"

const CHAIN = "eip155:8453"
const OWNER = getAddress("0x2ce8641036f22627402bd4b1b7d1ed8a8499b205")
const OTHER = getAddress("0x1111111111111111111111111111111111111111")
const FIRST = getAddress("0xfe38c07c5ef421b301ba07fc4c03041c848af09e")
const SECOND = getAddress("0x50c04a6b066d659fe2f66f6388cf8dd394036632")
const OPEN_FORM = getAddress("0xf5d8c439b6b305952f1c3125965bc339959226d1")

type Owners = Record<Address, Record<number, Address>>

/** Runs the few opcodes an ownership scan uses, with `ownerOf` answered from `owners`. */
function runScan(code: Hex, owners: Owners): Hex {
  const bytes = Buffer.from(code.slice(2), "hex")
  const memory = Buffer.alloc(1 << 16)
  const stack: bigint[] = []
  const pop = () => stack.pop()!
  const word = (offset: number) =>
    BigInt(`0x${memory.subarray(offset, offset + 32).toString("hex")}`)
  const store = (offset: number, value: bigint) =>
    memory.write(value.toString(16).padStart(64, "0"), offset, "hex")
  const jump = (target: bigint) => {
    if (bytes[Number(target)] !== 0x5b) throw new Error(`Bad jump to ${target}`)
    return Number(target)
  }
  for (let pc = 0; ; ) {
    const op = bytes[pc++]!
    if (op >= 0x60 && op <= 0x7f) {
      const size = op - 0x5f
      stack.push(BigInt(`0x${bytes.subarray(pc, pc + size).toString("hex")}`))
      pc += size
    } else if (op >= 0x80 && op <= 0x8f) stack.push(stack.at(-(op - 0x7f))!)
    else if (op === 0x90) stack.push(pop(), pop())
    else if (op === 0x01) stack.push(pop() + pop())
    else if (op === 0x03) stack.push(pop() - pop())
    else if (op === 0x11 || op === 0x14) {
      const [a, b] = [pop(), pop()]
      stack.push((op === 0x11 ? a > b : a === b) ? 1n : 0n)
    } else if (op === 0x15) stack.push(pop() === 0n ? 1n : 0n)
    else if (op === 0x16) stack.push(pop() & pop())
    else if (op === 0x17) stack.push(pop() | pop())
    else if (op === 0x1b) {
      const shift = pop()
      stack.push(BigInt.asUintN(256, pop() << shift))
    } else if (op === 0x50) pop()
    else if (op === 0x51) stack.push(word(Number(pop())))
    else if (op === 0x52) {
      const offset = Number(pop())
      store(offset, pop())
    } else if (op === 0x56) pc = jump(pop())
    else if (op === 0x57) {
      const target = pop()
      if (pop() !== 0n) pc = jump(target)
    } else if (op === 0x5a) stack.push(1_000_000n)
    else if (op === 0x5b) continue
    else if (op === 0xfa) {
      const [, address, input, , output] = [pop(), pop(), pop(), pop(), pop(), pop()]
      expect(memory.subarray(Number(input), Number(input) + 4).toString("hex")).toBe("6352211e")
      const contract = getAddress(`0x${address!.toString(16).padStart(40, "0")}`)
      const holder = owners[contract]?.[Number(word(Number(input) + 4))]
      // A revert still writes its data to the output area.
      store(Number(output), holder ? BigInt(holder) : BigInt(OWNER))
      stack.push(holder ? 1n : 0n)
    } else if (op === 0xf3) {
      const offset = Number(pop())
      return `0x${memory.subarray(offset, offset + Number(pop())).toString("hex")}`
    } else throw new Error(`Unexpected opcode ${op.toString(16)}`)
  }
}

interface Read {
  address: Address
  functionName: string
  args?: readonly unknown[]
}

function fakeClient(owners: Owners, overrides: { supply?: number; balance?: bigint } = {}) {
  const held = (contract: Address) =>
    Object.entries(owners[contract] ?? {}).filter(([, holder]) => holder === OWNER)
  const answer = ({ address, functionName, args = [] }: Read) => {
    const openForm = address === EVM_NETWORKS[CHAIN].openFormFactory
    if (functionName === "projectId") return openForm ? 1n : 2n
    if (functionName === "projects")
      return openForm ? OPEN_FORM : [FIRST, SECOND][Number(args[0]) - 1]
    if (functionName === "balanceOf") return overrides.balance ?? BigInt(held(address).length)
    if (functionName === "totalSupply")
      return BigInt(overrides.supply ?? Object.keys(owners[address] ?? {}).length)
    if (functionName === "tokenOfOwnerByIndex") return BigInt(held(address)[Number(args[1])]![0])
    throw new Error(`Unexpected read ${functionName}`)
  }
  const multicall = vi.fn(async ({ contracts }: { contracts: Read[] }) => contracts.map(answer))
  const call = vi.fn(async ({ data }: { data: Hex }) => ({ data: runScan(data, owners) }))
  return { client: { multicall, call } as unknown as PublicClient, multicall, call }
}

const collections = { editions: [FIRST, SECOND], openForm: [OPEN_FORM] }

describe("readFxhashCollections", () => {
  it("lists the collections of both factories", async () => {
    const { client } = fakeClient({})
    await expect(readFxhashCollections(client, CHAIN)).resolves.toEqual(collections)
  })

  it("adds caller-supplied collections once", () => {
    const known = [{ address: OTHER.toLowerCase() }, { address: SECOND }, { address: OTHER }]
    expect(withKnownCollections(collections, known).editions).toEqual([FIRST, SECOND, OTHER])
  })
})

describe("readableCollections", () => {
  const failure = (message: string) => ({ status: "failure", error: new Error(message) })
  const success = { status: "success", result: 0n }

  it("drops addresses that are not token contracts", async () => {
    const multicall = vi
      .fn()
      .mockResolvedValue([success, success, failure("returned no data"), failure("reverted")])
    await expect(
      readableCollections({ multicall } as unknown as PublicClient, CHAIN, [
        { address: FIRST },
        { address: OTHER },
      ]),
    ).resolves.toEqual([{ address: FIRST }])
  })

  it("rejects when the RPC does not answer", async () => {
    const multicall = vi.fn().mockResolvedValue([failure("HTTP 503"), failure("HTTP 503")])
    await expect(
      readableCollections({ multicall } as unknown as PublicClient, CHAIN, [{ address: FIRST }]),
    ).rejects.toThrow("HTTP 503")
  })
})

describe("encodeOwnerScan", () => {
  it("returns only ids of the owner, keyed by range, and ignores reverted reads", () => {
    const owners: Owners = {
      [FIRST]: { 1: OWNER, 2: OTHER, 3: OWNER },
      [SECOND]: { 7: OWNER },
    }
    const output = runScan(
      encodeOwnerScan(OWNER, [
        { contract: FIRST, from: 0, to: 5 },
        { contract: SECOND, from: 7, to: 7 },
      ]),
      owners,
    )
    const words = output
      .slice(2)
      .match(/.{64}/g)!
      .map(word => BigInt(`0x${word}`))
    expect(words).toEqual([2n, 1n, 3n, (1n << 32n) | 7n])
  })
})

describe("packRanges", () => {
  it("covers every id once within the per-call limit", () => {
    const groups = packRanges([
      { contract: FIRST, from: 0, to: 3_999 },
      { contract: SECOND, from: 0, to: 11_999 },
    ])
    const size = (ranges: { from: number; to: number }[]) =>
      ranges.reduce((sum, range) => sum + range.to - range.from + 1, 0)
    expect(groups.map(size)).toEqual([5_000, 5_000, 5_000, 1_000])
    expect(groups[1]![0]).toEqual({ contract: SECOND, from: 1_000, to: 5_999 })
  })
})

describe("readOwnedTokens", () => {
  const owners: Owners = {
    [FIRST]: { 1: OTHER, 2: OWNER, 3: OWNER },
    [SECOND]: { 1: OTHER },
    [OPEN_FORM]: { 4: OWNER, 90: OWNER },
  }

  it("finds edition and open form tokens without reading logs", async () => {
    const { client, call } = fakeClient(owners)
    await expect(readOwnedTokens(client, CHAIN, OWNER, collections)).resolves.toEqual([
      { contract: FIRST, tokenId: "2" },
      { contract: FIRST, tokenId: "3" },
      { contract: OPEN_FORM, tokenId: "4" },
      { contract: OPEN_FORM, tokenId: "90" },
    ])
    expect(call).toHaveBeenCalledOnce()
  })

  it("does not scan when the address holds nothing", async () => {
    const { client, call } = fakeClient({ [FIRST]: { 1: OTHER } })
    await expect(readOwnedTokens(client, CHAIN, OWNER, collections)).resolves.toEqual([])
    expect(call).not.toHaveBeenCalled()
  })

  it("looks past the supply when ids were burned", async () => {
    const { client } = fakeClient({ [FIRST]: { 1: OTHER, 9: OWNER } })
    await expect(readOwnedTokens(client, CHAIN, OWNER, collections)).resolves.toEqual([
      { contract: FIRST, tokenId: "9" },
    ])
  })

  it("rejects instead of returning fewer tokens than the balance", async () => {
    const { client } = fakeClient({ [FIRST]: { 1: OWNER } }, { balance: 2n, supply: 1 })
    await expect(
      readOwnedTokens(client, CHAIN, OWNER, { editions: [FIRST], openForm: [] }),
    ).rejects.toThrow(/Could not find every token/)
  })

  it("splits a scan the RPC finds too large", async () => {
    const many = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [i + 1, OWNER]))
    const { client, call } = fakeClient({ [FIRST]: many })
    call.mockRejectedValueOnce(new Error("CreateContractSizeLimit"))
    await expect(readOwnedTokens(client, CHAIN, OWNER, collections)).resolves.toHaveLength(1_000)
    expect(call).toHaveBeenCalledTimes(3)
  })

  it("does not split when the RPC is unreachable", async () => {
    const { client, call } = fakeClient(owners)
    call.mockRejectedValue(new HttpRequestError({ url: "https://rpc.example", status: 503 }))
    await expect(readOwnedTokens(client, CHAIN, OWNER, collections)).rejects.toThrow(/HTTP request/)
    expect(call).toHaveBeenCalledOnce()
  })

  it("splits when the RPC rejects a large scan with an HTTP error", async () => {
    const many = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [i + 1, OWNER]))
    const { client, call } = fakeClient({ [FIRST]: many })
    call.mockRejectedValueOnce(new HttpRequestError({ url: "https://rpc.example", status: 413 }))
    await expect(readOwnedTokens(client, CHAIN, OWNER, collections)).resolves.toHaveLength(1_000)
  })

  it("rejects when the RPC returns no scan result", async () => {
    const { client, call } = fakeClient(owners)
    call.mockResolvedValue({ data: "0x" })
    await expect(readOwnedTokens(client, CHAIN, OWNER, collections)).rejects.toThrow(
      "did not run the ownership scan",
    )
  })
})

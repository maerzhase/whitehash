import type { PublicClient } from "viem"
import { describe, expect, it, vi } from "vitest"
import { buildOpenFormArtifactUri, recoverOpenFormTokens } from "./open-form.js"

// DIORAMAS #52 on Base with its parent #18 and grandparent #15.
const contract = "0xED49621Bdc46E1Be8D4E1f9E8D72df02bC15916e"
const generatorUri = "onchfs://9d8ba81a3b8b31d0ca3ec162fc0003dc96486858e898cb192f2cd4a00f189864"
const seeds: Record<string, string> = {
  "52": "0x9daac392118c30a8c3c8ce533324d6678484b52bab7d83407e422b4fac80e075",
  "18": "0x45f19a8e4fcabba2910a6e5623c40d850f01af00d461e9c771f8a9b6b515925d",
  "15": "0x07eb9b481d216150030070186f35a5cfba15d61af90ea6d747b9111f8eea9bcd",
}
// From the metadata fxhash published for #52.
const publishedArtifactUri = `${generatorUri}/?fxchain=BASE&fxiteration=52&fxminter=0xf833EE57B17463790ADA306E20AAfF861E2195bC&fxhash=${seeds["52"]}&parentHashesUpdate=41db41a658800000#lineage=${seeds["15"]},${seeds["18"]}`

const failure = { status: "failure", error: new Error("reverted") }

function fakeClient(
  options: { uri?: string; lastIteration?: bigint; missingSeed?: string } = {},
): PublicClient {
  const answer = ({ functionName, args }: { functionName: string; args: readonly bigint[] }) => {
    const id = String(args[0])
    if (functionName === "versionInfo") {
      return ["0x", "", options.uri ?? "ipfs://QmProject", options.lastIteration ?? 0n, "0x"]
    }
    if (!seeds[id] || options.missingSeed === id) return undefined
    if (functionName === "tokenInfo") return [0n, 1n, seeds[id], false]
    const lineage = [52n, 18n, 15n]
    return [lineage.slice(lineage.indexOf(args[0]!)), []]
  }
  return {
    multicall: vi.fn(async ({ contracts }) =>
      contracts.map((read: Parameters<typeof answer>[0]) => {
        const result = answer(read)
        return result ? { status: "success", result } : failure
      }),
    ),
  } as unknown as PublicClient
}

const project = { name: "DIORAMAS", generativeUri: generatorUri }

describe("recoverOpenFormTokens", () => {
  it("rebuilds the published render state from contract state and project metadata", async () => {
    const fetchMetadata = vi.fn().mockResolvedValue(project)
    const [token] = await recoverOpenFormTokens(
      fakeClient(),
      "eip155:8453",
      [{ contract, tokenId: "52" }],
      fetchMetadata,
    )
    expect(token).toMatchObject({ name: "DIORAMAS #52", iterationHash: seeds["52"], generatorUri })

    const recovered = new URL(token!.artifactUri!)
    const published = new URL(publishedArtifactUri)
    expect(recovered.hash).toBe(published.hash)
    expect(recovered.host + recovered.pathname).toBe(published.host + published.pathname)
    for (const key of ["fxchain", "fxiteration", "fxhash"]) {
      expect(recovered.searchParams.get(key)).toBe(published.searchParams.get(key))
    }
    expect(fetchMetadata).toHaveBeenCalledExactlyOnceWith("ipfs://QmProject")
  })

  it("reads the generator from a token file once a version is finalized", async () => {
    const fetchMetadata = vi.fn(async (uri: string) =>
      uri === "ipfs://QmFolder/800/metadata.json" ? { name: "DIORAMAS #800", generatorUri } : null,
    )
    const [token] = await recoverOpenFormTokens(
      fakeClient({ uri: "ipfs://QmFolder", lastIteration: 800n }),
      "eip155:8453",
      [{ contract, tokenId: "52" }],
      fetchMetadata,
    )
    expect(token).toMatchObject({ name: "DIORAMAS #52", generatorUri })
  })

  it("tells a document it could not read from a contract that names none", async () => {
    const recover = async (uri: string) => {
      const items = [{ contract, tokenId: "52" }]
      return (
        await recoverOpenFormTokens(fakeClient({ uri }), "eip155:8453", items, async () => null)
      )[0]
    }
    expect(await recover("ipfs://QmLost")).toMatchObject({
      generatorUri: null,
      generatorUnread: true,
    })
    expect(await recover("")).not.toHaveProperty("generatorUnread")
  })

  it("claims no artwork when an ancestor seed is missing", async () => {
    const [token] = await recoverOpenFormTokens(
      fakeClient({ missingSeed: "15" }),
      "eip155:8453",
      [{ contract, tokenId: "52" }],
      async () => project,
    )
    expect(token).toMatchObject({ iterationHash: seeds["52"], artifactUri: null })
  })

  it.each([1, 2, 3])("rejects when RPC request %i fails", async request => {
    const client = fakeClient()
    const answer = vi.mocked(client.multicall).getMockImplementation()!
    let count = 0
    vi.mocked(client.multicall).mockImplementation((async (input: { contracts: unknown[] }) =>
      ++count === request
        ? input.contracts.map(() => ({ status: "failure", error: new Error("HTTP 503") }))
        : answer(input as never)) as never)
    await expect(
      recoverOpenFormTokens(
        client,
        "eip155:8453",
        [{ contract, tokenId: "52" }],
        async () => project,
      ),
    ).rejects.toThrow("HTTP 503")
  })

  it("keeps order and leaves other contracts unrecovered", async () => {
    const tokens = await recoverOpenFormTokens(
      fakeClient(),
      "eip155:8453",
      [
        { contract, tokenId: "999" },
        { contract, tokenId: "15" },
      ],
      async () => project,
    )
    expect(tokens[0]).toBeNull()
    expect(tokens[1]!.artifactUri).toBe(
      buildOpenFormArtifactUri({
        generatorUri,
        seed: seeds["15"]!,
        tokenId: "15",
        ancestorSeeds: [],
      }),
    )
  })
})

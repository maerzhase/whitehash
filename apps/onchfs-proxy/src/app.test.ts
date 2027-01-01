import { describe, expect, it } from "vitest"
import { createApp } from "./app.js"
import { PROXY_NETWORKS, rpcsFor } from "./networks.js"

describe("createApp", () => {
  const app = createApp({ env: {} })

  it("serves /health with the network list", async () => {
    const res = await app.request("/health")
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; networks: string[] }
    expect(body.ok).toBe(true)
    expect(body.networks).toContain("eip155-8453")
    expect(body.networks).toContain("tezos-mainnet")
  })

  it("describes usage at /", async () => {
    const res = await app.request("/")
    const body = (await res.json()) as { usage: string }
    expect(body.usage).toContain("networkSlug")
  })

  it("passes on only the artwork headers it needs", async () => {
    const artwork = createApp({
      env: {},
      resolve: async () => ({
        status: 200,
        content: new TextEncoder().encode("art"),
        headers: {
          "Content-Type": "text/html",
          "Set-Cookie": "a=1",
          "Service-Worker-Allowed": "/",
          Location: "https://elsewhere.example/",
        },
      }),
    })
    const res = await artwork.request("/eip155-1/abc/")
    expect(await res.text()).toBe("art")
    expect(Object.fromEntries(res.headers)).toEqual({
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=31536000, immutable",
      "content-type": "text/html",
    })
  })

  it.each([
    ["text/javascript; charset=utf-8", "private"],
    ["application/x-ecmascript", "private"],
    [null, "private"],
    ["image/png", "public"],
  ])("keeps %s in %s caches", async (type, scope) => {
    const headers: Record<string, string> = type ? { "content-type": type } : {}
    const artwork = createApp({
      env: {},
      resolve: async () => ({ status: 200, content: new Uint8Array([1]), headers }),
    })
    const res = await artwork.request("/eip155-1/abc/file")
    expect(res.headers.get("cache-control")).toBe(`${scope}, max-age=31536000, immutable`)
    expect(res.headers.get("vary")).toBe(scope === "private" ? "Service-Worker" : null)
  })

  it("keeps redirects and refuses service worker scripts", async () => {
    const artwork = createApp({
      env: {},
      resolve: async () => ({
        status: 308,
        content: new Uint8Array(),
        headers: { Location: "/abc/index.html" },
      }),
    })
    const redirect = await artwork.request("/eip155-1/abc")
    expect(redirect.status).toBe(308)
    expect(redirect.headers.get("location")).toBe("/abc/index.html")
    const worker = await artwork.request("/eip155-1/abc/sw.js", {
      headers: { "Service-Worker": "script" },
    })
    expect(worker.status).toBe(403)
  })
})

describe("rpcsFor", () => {
  const network = PROXY_NETWORKS.find(n => n.slug === "eip155-8453")!

  it("uses defaults when no env override", () => {
    expect(rpcsFor(network, {})).toEqual(network.defaultRpcs)
  })

  it("parses a comma-separated env override", () => {
    expect(rpcsFor(network, { ONCHFS_BASE_RPCS: "https://a.example, https://b.example" })).toEqual([
      "https://a.example",
      "https://b.example",
    ])
  })

  it("falls back to defaults for an empty override", () => {
    expect(rpcsFor(network, { ONCHFS_BASE_RPCS: "  " })).toEqual(network.defaultRpcs)
  })
})

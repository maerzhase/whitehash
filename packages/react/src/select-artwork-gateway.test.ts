import { afterEach, expect, it, vi } from "vitest"
import { selectArtworkGateway } from "./select-artwork-gateway.js"

const artifact = "/ipfs/QmArtwork/?fxhash=seed#0x1234"
const urls = [
  `https://first.example${artifact}`,
  `https://second.example${artifact}`,
  `https://third.example${artifact}`,
]

afterEach(() => vi.unstubAllGlobals())

it("skips HTTP 429 and network failures, preserving the seed and parameters", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockRejectedValueOnce(new TypeError("Network error"))
    .mockResolvedValueOnce(new Response(null))
  vi.stubGlobal("fetch", fetch)

  await expect(selectArtworkGateway(urls, new AbortController().signal)).resolves.toBe(urls[2])
  expect(fetch.mock.calls.map(([url, options]) => [url, options.method])).toEqual(
    urls.map(url => [url, "HEAD"]),
  )
})

it("returns no URL when every gateway fails", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
  vi.stubGlobal("fetch", fetch)

  await expect(selectArtworkGateway(urls, new AbortController().signal)).resolves.toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(3)
})

it("stops trying gateways when playback is cancelled", async () => {
  const controller = new AbortController()
  const fetch = vi.fn().mockImplementation(() => {
    controller.abort()
    return Promise.reject(new Error("Aborted"))
  })
  vi.stubGlobal("fetch", fetch)

  await expect(selectArtworkGateway(urls, controller.signal)).resolves.toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(1)
})

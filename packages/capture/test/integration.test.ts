import { readFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { capture, CaptureMode, CaptureTriggerMode } from "../src/index.js"
import { findLocalChrome, localProvider } from "../src/browser/local.js"

const runIntegration = process.env.WHITEHASH_CAPTURE_INTEGRATION === "1"
const fixturePath = fileURLToPath(new URL("./fixtures/artwork/index.html", import.meta.url))

describe.runIf(runIntegration)("real Chromium capture fixture", () => {
  let server: Server
  let baseUrl: string
  let privateRequests = 0

  beforeAll(async () => {
    const fixture = await readFile(fixturePath)
    server = createServer((request, response) => {
      if (request.url?.startsWith("/redirect")) {
        const target = new URL(request.url, "http://localhost").searchParams.get("to") ?? "/"
        response.writeHead(302, { Location: target }).end()
      } else if (request.url?.startsWith("/leave")) {
        response
          .writeHead(200, { "Content-Type": "text/html" })
          .end(`<script>setTimeout(() => { location.href = "/private/" }, 50)</script>`)
      } else if (request.url?.startsWith("/rename")) {
        response
          .writeHead(200, { "Content-Type": "text/html" })
          .end(`<script>history.replaceState({}, "", "/")</script>`)
      } else if (request.url === "/preload-popup") {
        response
          .writeHead(200, { "Content-Type": "text/html" })
          .end(`<script>setTimeout(() => { opener.location = "/preload-done" }, 500)</script>`)
      } else if (request.url?.startsWith("/preload?")) {
        const query = new URL(request.url, "http://localhost").searchParams
        const kind = query.get("kind")
        const popup = query.has("back") ? `open("/preload-popup")` : ""
        response.writeHead(200, { "Content-Type": "text/html" }).end(
          `<script type="speculationrules">{"${kind}":[{"source":"list","urls":["/private/"],"eagerness":"immediate"}]}</script>
          <script>setTimeout(() => { ${popup}; location.replace("/private/") }, 600)</script>`,
        )
      } else if (request.url?.startsWith("/private/")) {
        privateRequests += 1
        response.writeHead(200, { "Content-Type": "text/html" }).end("private")
      } else if (request.url?.startsWith("/error")) {
        response.writeHead(503).end("unavailable")
      } else {
        response.writeHead(200, { "Content-Type": "text/html" }).end(fixture)
      }
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve())),
    )
  })

  it.each(["event", "console"] as const)(
    "captures the immediate %s trigger and v3 features",
    async trigger => {
      const result = await capture({
        url: `${baseUrl}/?trigger=${trigger}`,
        allowlist: [baseUrl],
        browser: localProvider({
          executablePath: findLocalChrome(),
          userDataDir: `/tmp/whitehash-capture-${trigger}`,
        }),
        settings: {
          mode: CaptureMode.CANVAS,
          canvasSelector: "#art",
          triggerMode: CaptureTriggerMode.FN_TRIGGER,
        },
        maxTriggerWaitMs: 1_000,
      })
      expect(result.image.subarray(1, 4).toString()).toBe("PNG")
      expect(result.features).toEqual([
        { name: "Color", value: "teal" },
        { name: "Count", value: 2 },
      ])
    },
    15_000,
  )

  it("applies the allowlist to redirects and later navigations", async () => {
    const options = {
      allowlist: [`${baseUrl}/public/`, `${baseUrl}/redirect`, `${baseUrl}/leave`],
      browser: localProvider({ executablePath: findLocalChrome() }),
      settings: {
        mode: CaptureMode.VIEWPORT,
        resolution: { x: 256, y: 256 },
        triggerMode: CaptureTriggerMode.DELAY,
        delay: 500,
      },
    }
    for (const path of ["/redirect?to=/private/", "/leave"]) {
      await expect(capture({ ...options, url: baseUrl + path })).rejects.toMatchObject({
        code: "UNSUPPORTED_URL",
      })
    }
    expect(privateRequests).toBe(0)
    const redirected = await capture({ ...options, url: `${baseUrl}/redirect?to=/public/` })
    expect(redirected.image.subarray(1, 4).toString()).toBe("PNG")
  }, 20_000)

  it.each(["prefetch", "prerender"])(
    "refuses a page shown from a %s",
    async kind => {
      await expect(
        capture({
          url: `${baseUrl}/preload?kind=${kind}`,
          allowlist: [`${baseUrl}/preload`],
          browser: localProvider({ executablePath: findLocalChrome() }),
          settings: {
            mode: CaptureMode.VIEWPORT,
            resolution: { x: 256, y: 256 },
            triggerMode: CaptureTriggerMode.DELAY,
            delay: 1_500,
          },
        }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_URL" })
    },
    15_000,
  )

  it("allows an artwork to change its own address", async () => {
    const result = await capture({
      url: `${baseUrl}/rename`,
      allowlist: [`${baseUrl}/rename`],
      browser: localProvider({ executablePath: findLocalChrome() }),
      settings: {
        mode: CaptureMode.VIEWPORT,
        resolution: { x: 256, y: 256 },
        triggerMode: CaptureTriggerMode.DELAY,
        delay: 300,
      },
    })
    expect(result.image.subarray(1, 4).toString()).toBe("PNG")
  }, 15_000)

  it("refuses a page that was only shown for a moment", async () => {
    await expect(
      capture({
        url: `${baseUrl}/preload?kind=prefetch&back=1`,
        allowlist: [`${baseUrl}/preload`],
        browser: localProvider({ executablePath: findLocalChrome() }),
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 256 },
          triggerMode: CaptureTriggerMode.DELAY,
          delay: 2_000,
        },
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_URL" })
  }, 15_000)

  it("uses timeout fallback and rejects non-200 pages", async () => {
    const browser = localProvider({ executablePath: findLocalChrome() })
    await expect(
      capture({
        url: `${baseUrl}/error`,
        browser,
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 256 },
          delay: 0,
        },
      }),
    ).rejects.toMatchObject({ code: "HTTP_ERROR" })

    const fallback = await capture({
      url: baseUrl,
      browser,
      settings: {
        mode: CaptureMode.VIEWPORT,
        resolution: { x: 256, y: 256 },
        triggerMode: CaptureTriggerMode.FN_TRIGGER,
      },
      maxTriggerWaitMs: 10,
      useFallbackCaptureOnTimeout: true,
    })
    expect(fallback.triggeredBy).toBe("timeout-fallback")
  }, 15_000)

  it("encodes multiple viewport frames as a GIF", async () => {
    const result = await capture({
      url: baseUrl,
      browser: localProvider({ executablePath: findLocalChrome() }),
      settings: {
        mode: CaptureMode.VIEWPORT,
        resolution: { x: 256, y: 256 },
        delay: 0,
        gif: true,
        frameCount: 2,
        captureInterval: 10,
      },
    })
    const { default: sharp } = await import("sharp")
    expect(result.mimeType).toBe("image/gif")
    expect(result.image.subarray(0, 6).toString()).toBe("GIF89a")
    expect((await sharp(result.image, { animated: true }).metadata()).pages).toBe(2)
  }, 15_000)
})

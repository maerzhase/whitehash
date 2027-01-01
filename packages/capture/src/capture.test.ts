import { EventEmitter } from "node:events"
import type { Browser, ConsoleMessage, Page } from "puppeteer-core"
import { describe, expect, it } from "vitest"
import { assertUrlAllowed } from "./allowlist.js"
import { capture } from "./capture.js"
import { CaptureError } from "./errors.js"
import { CaptureMode, CaptureTriggerMode } from "./types.js"

class FakePage extends EventEmitter {
  binding?: () => void
  status = 200
  screenshotBytes = Buffer.from("png")
  gotoError?: Error
  viewport?: { width: number; height: number; deviceScaleFactor?: number }
  trigger: "event" | "console" | "none" = "none"
  canvas: { dataUrl: string; width: number; height: number } | null = {
    dataUrl: `data:image/png;base64,${Buffer.from("canvas").toString("base64")}`,
    width: 1024,
    height: 512,
  }

  async exposeFunction(_name: string, callback: () => void) {
    this.binding = callback
  }
  async evaluateOnNewDocument() {}
  frame = {}
  session = Object.assign(new EventEmitter(), { send: async () => ({}) })
  mainFrame() {
    return this.frame
  }
  intercepting = false
  async setRequestInterception(value: boolean) {
    this.intercepting = value
  }
  async createCDPSession() {
    return this.session
  }
  async setViewport(viewport: typeof this.viewport) {
    this.viewport = viewport
  }
  async goto() {
    if (this.gotoError) throw this.gotoError
    if (this.trigger === "event") this.binding?.()
    if (this.trigger === "console") {
      this.emit("console", { text: () => "FXPREVIEW" } as ConsoleMessage)
    }
    return { status: () => this.status }
  }
  async screenshot() {
    return this.screenshotBytes
  }
  async $eval() {
    if (!this.canvas) throw new Error("missing selector")
    return this.canvas
  }
  async evaluate() {
    return JSON.stringify({
      Color: "cyan",
      Count: 3,
      Nested: { dropped: true },
    })
  }
}

function fakeBrowser(page: FakePage) {
  let closed = false
  return {
    browser: {
      newPage: async () => page as unknown as Page,
      close: async () => {
        closed = true
      },
    } as unknown as Browser,
    isClosed: () => closed,
  }
}

describe("capture", () => {
  it.each(["event", "console"] as const)(
    "handles an immediate %s fxpreview signal installed before navigation",
    async trigger => {
      const page = new FakePage()
      page.trigger = trigger
      const browser = fakeBrowser(page)
      const result = await capture({
        url: "https://art.example/token",
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 300 },
          triggerMode: CaptureTriggerMode.FN_TRIGGER,
        },
        browser: browser.browser,
        maxTriggerWaitMs: 10,
      })
      expect(result.triggeredBy).toBe(trigger)
      expect(result.image).toEqual(Buffer.from("png"))
      expect(result.features).toEqual([
        { name: "Color", value: "cyan" },
        { name: "Count", value: 3 },
      ])
      expect(page.viewport).toEqual({ width: 256, height: 300, deviceScaleFactor: 1 })
      expect(browser.isClosed()).toBe(true)
    },
  )

  it("captures the intrinsic canvas resolution", async () => {
    const page = new FakePage()
    const result = await capture({
      url: "https://art.example/token",
      settings: {
        mode: CaptureMode.CANVAS,
        canvasSelector: "#art",
        delay: 0,
      },
      browser: fakeBrowser(page).browser,
      maxDimension: 1024,
    })
    expect(result.image).toEqual(Buffer.from("canvas"))
    expect(page.viewport).toEqual({ width: 800, height: 800, deviceScaleFactor: 1 })
  })

  it("falls back after a bounded trigger timeout when configured", async () => {
    const page = new FakePage()
    const result = await capture({
      url: "https://art.example/token",
      settings: {
        mode: CaptureMode.VIEWPORT,
        resolution: { x: 256, y: 256 },
        triggerMode: CaptureTriggerMode.FN_TRIGGER,
      },
      browser: fakeBrowser(page).browser,
      maxTriggerWaitMs: 1,
      useFallbackCaptureOnTimeout: true,
    })
    expect(result.triggeredBy).toBe("timeout-fallback")
  })

  it("distinguishes navigation and trigger timeouts", async () => {
    const navigationPage = new FakePage()
    navigationPage.gotoError = Object.assign(new Error("late"), { name: "TimeoutError" })
    await expect(
      capture({
        url: "https://art.example/token",
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 256 },
          delay: 0,
        },
        browser: fakeBrowser(navigationPage).browser,
      }),
    ).rejects.toMatchObject({ code: "TIMEOUT" })

    await expect(
      capture({
        url: "https://art.example/token",
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 256 },
          triggerMode: CaptureTriggerMode.FN_TRIGGER,
        },
        browser: fakeBrowser(new FakePage()).browser,
        maxTriggerWaitMs: 1,
      }),
    ).rejects.toMatchObject({ code: "TIMEOUT" })
  })

  it("maps non-200 responses and missing canvases to stable errors", async () => {
    const page = new FakePage()
    page.status = 503
    await expect(
      capture({
        url: "https://art.example/token",
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 256 },
          delay: 0,
        },
        browser: fakeBrowser(page).browser,
      }),
    ).rejects.toMatchObject({ code: "HTTP_ERROR" })

    const canvasPage = new FakePage()
    canvasPage.canvas = null
    await expect(
      capture({
        url: "https://art.example/token",
        settings: { mode: CaptureMode.CANVAS, canvasSelector: "canvas", delay: 0 },
        browser: fakeBrowser(canvasPage).browser,
      }),
    ).rejects.toMatchObject({ code: "CANVAS_CAPTURE_FAILED" } satisfies Partial<CaptureError>)
  })

  it("enforces a URL prefix allowlist", async () => {
    await expect(
      capture({
        url: "https://untrusted.example/art",
        allowlist: ["https://art.example/"],
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 256 },
          delay: 0,
        },
        browser: fakeBrowser(new FakePage()).browser,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_URL" })
  })

  it.each([
    ["https://art.example", "https://art.example/token", true],
    ["https://art.example", "https://art.example.evil.test/", false],
    ["https://art.example", "https://art.example@evil.test/", false],
    ["https://art.example", "https://user@art.example/", false],
    ["https://art.example", "http://art.example/", false],
    ["https://art.example", "https://art.example:8443/", false],
    ["https://art.example:443/", "https://ART.example/token", true],
    ["https://art.example/public/", "https://art.example/public/1?seed=a/../b", true],
    ["https://art.example/public/", "https://art.example/public/../admin", false],
    ["https://art.example/public/", "https://art.example/public/%2e%2e/admin", false],
    ["https://art.example/public/", "https://art.example/public/..%2fadmin", false],
    ["https://art.example/public/", "https://art.example/public/..%5cadmin", false],
    ["https://art.example/token?id=", "https://art.example/token?id=7", true],
    ["https://art.example/token?id=", "https://art.example/other?id=7", false],
    ["https://", "https://art.example/", false],
  ])("with %s listed, %s is allowed: %s", (entry, url, allowed) => {
    const check = () => assertUrlAllowed(url, [entry])
    if (allowed) expect(check).not.toThrow()
    else expect(check).toThrow("not in the configured allowlist")
  })

  describe("with an allowlist, after the page loads", () => {
    const captureWith = (page: FakePage) =>
      capture({
        url: "https://art.example/token",
        allowlist: ["https://art.example/"],
        settings: { mode: CaptureMode.VIEWPORT, resolution: { x: 256, y: 256 }, delay: 0 },
        browser: fakeBrowser(page).browser,
      })
    const request = (url: string, frame: unknown) => {
      const outcome: string[] = []
      return {
        outcome,
        isInterceptResolutionHandled: () => false,
        isNavigationRequest: () => true,
        frame: () => frame,
        url: () => url,
        abort: async () => void outcome.push("abort"),
        continue: async () => void outcome.push("continue"),
      }
    }

    it("blocks a main page navigation and fails the capture", async () => {
      const page = new FakePage()
      const leaving = request("https://private.example/", page.frame)
      const framed = request("https://private.example/", {})
      page.goto = async () => {
        page.emit("request", framed)
        page.emit("request", leaving)
        return { status: () => 200 }
      }
      await expect(captureWith(page)).rejects.toMatchObject({ code: "UNSUPPORTED_URL" })
      expect(page.intercepting).toBe(true)
      expect(leaving.outcome).toEqual(["abort"])
      expect(framed.outcome).toEqual(["continue"])
    })

    it("rejects a page that was briefly shown without a request", async () => {
      const show = async (frame: { url: string; parentId?: string }) => {
        const page = new FakePage()
        page.screenshot = async () => {
          page.session.emit("Page.frameNavigated", { frame })
          page.session.emit("Page.frameNavigated", { frame: { url: "https://art.example/" } })
          return page.screenshotBytes
        }
        return captureWith(page)
      }
      const url = "https://private.example/"
      await expect(show({ url })).rejects.toMatchObject({ code: "UNSUPPORTED_URL" })
      await expect(show({ url, parentId: "main" })).resolves.toMatchObject({
        mimeType: "image/png",
      })
      await expect(show({ url: "about:blank" })).resolves.toMatchObject({ mimeType: "image/png" })
    })
  })

  it("enforces optional output byte and dimension guards", async () => {
    await expect(
      capture({
        url: "https://art.example/token",
        settings: {
          mode: CaptureMode.VIEWPORT,
          resolution: { x: 256, y: 256 },
          delay: 0,
        },
        browser: fakeBrowser(new FakePage()).browser,
        maxImageBytes: 2,
      }),
    ).rejects.toMatchObject({ code: "INVALID_PARAMETERS" })
  })
})

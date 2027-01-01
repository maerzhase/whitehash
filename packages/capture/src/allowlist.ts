import type { HTTPRequest, Page } from "puppeteer-core"
import { CaptureError } from "./errors.js"

function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/** True when a server that decodes the path again would leave the listed folder. */
function hidesParentSegment(url: URL): boolean {
  try {
    return decodeURIComponent(url.pathname).split(/[\\/]/).includes("..")
  } catch {
    return true
  }
}

/**
 * An entry allows its exact origin. Anything after the origin must be the start
 * of the normalized path and query, so an entry ending in "/" allows a folder.
 */
function matchesEntry(url: URL, entry: string): boolean {
  const allowed = parseUrl(entry)
  if (!allowed || url.origin !== allowed.origin || url.username || url.password) return false
  const prefix = allowed.pathname + allowed.search
  if (prefix === "/") return true
  return `${url.pathname}${url.search}`.startsWith(prefix) && !hidesParentSegment(url)
}

export function assertUrlAllowed(url: string, allowlist?: readonly string[]): void {
  const parsed = parseUrl(url)
  if (!parsed) throw new CaptureError("INVALID_PARAMETERS", "url must be absolute")
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CaptureError("UNSUPPORTED_URL", "Only HTTP(S) artwork URLs are supported")
  }
  if (allowlist && !allowlist.some(entry => matchesEntry(parsed, entry))) {
    throw new CaptureError("UNSUPPORTED_URL", "URL is not in the configured allowlist")
  }
}

/**
 * Apply the allowlist to every navigation of the page itself, including
 * redirects. Frames, popups, and files the artwork loads are not checked.
 * Returns a function that throws when the page was sent somewhere else.
 */
export async function guardNavigations(
  page: Page,
  allowlist: readonly string[],
): Promise<() => Promise<void>> {
  let blocked: unknown
  page.on("request", (request: HTTPRequest) => {
    if (request.isInterceptResolutionHandled()) return
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      try {
        assertUrlAllowed(request.url(), allowlist)
      } catch (error) {
        blocked ??= error
        void request.abort("aborted").catch(() => {})
        return
      }
    }
    void request.continue().catch(() => {})
  })
  await page.setRequestInterception(true)
  // A page can preload a document and then show it without another request, so
  // also check every document the browser shows, however briefly.
  const session = await page.createCDPSession()
  session.on("Page.frameNavigated", ({ frame }) => {
    if (frame.parentId || !/^https?:/i.test(frame.url)) return
    try {
      assertUrlAllowed(frame.url, allowlist)
    } catch (error) {
      blocked ??= error
    }
  })
  await session.send("Page.enable")
  return async () => {
    // Events arrive in order, so this reply means none is still on its way.
    await session.send("Page.getFrameTree")
    if (blocked) throw blocked
  }
}

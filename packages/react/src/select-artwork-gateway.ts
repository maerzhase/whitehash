/** Check the HTTP response before navigating, since cross-origin iframes hide HTTP errors. */
export async function selectArtworkGateway(
  urls: readonly string[],
  signal: AbortSignal,
): Promise<string | undefined> {
  for (const url of urls) {
    if (signal.aborted) return undefined
    try {
      const response = await fetch(url, {
        method: "HEAD",
        credentials: "omit",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      })
      if (response.ok && !signal.aborted) return url
    } catch {
      // Network errors, CORS failures, and timeouts advance to the next gateway.
    }
  }
  return undefined
}

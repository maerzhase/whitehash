import {
  type LiveViewStatus,
  renderArtifactUri,
  tokenKey,
  type WhitehashClient,
  type WhitehashToken,
} from "@whitehash/chain-reader"
import { ARTWORK_IFRAME_ALLOW, ARTWORK_IFRAME_SANDBOX } from "@whitehash/core"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useWhitehash } from "./context.js"
import { selectArtworkGateway } from "./select-artwork-gateway.js"

export { ARTWORK_IFRAME_ALLOW, ARTWORK_IFRAME_SANDBOX }

export interface ArtworkIframeProps {
  title: string
  src: string | undefined
  sandbox: string
  allow: string
}

/** Own the play state and security attributes for a live artwork iframe. */
export function useArtworkFrame(
  token: WhitehashToken,
  options: { client?: WhitehashClient } = {},
): {
  status: LiveViewStatus
  playing: boolean
  failed: boolean
  play: () => void
  stop: () => void
  iframeProps: ArtworkIframeProps
} {
  const context = useWhitehash()
  const client = options.client ?? context.client
  const status = client.liveViewStatus(token)
  const [requested, setRequested] = useState(false)
  const [selection, setSelection] = useState<{ urls: string[]; url?: string }>()
  const identity = tokenKey(token)
  const uri = renderArtifactUri(token)
  const { chain } = token
  const primaryUrl = status.kind === "ok" ? status.url : undefined
  const urls = useMemo(
    () => (primaryUrl && uri ? client.resolveUriAll(uri, { chain }) : []),
    [chain, client, primaryUrl, uri],
  )

  useEffect(() => setRequested(false), [identity, urls])
  useEffect(() => {
    if (!requested || urls.length < 2) return
    const controller = new AbortController()
    void selectArtworkGateway(urls, controller.signal).then(url => {
      if (controller.signal.aborted) return
      setSelection({ urls, url })
      if (!url) setRequested(false)
    })
    return () => controller.abort()
  }, [requested, urls])

  const failed = selection?.urls === urls && !selection.url
  const playing = requested && !!primaryUrl && !failed
  const selectedUrl = selection?.urls === urls ? selection.url : undefined
  const src = requested && urls.length > 1 ? selectedUrl : primaryUrl

  const play = useCallback(() => {
    if (!primaryUrl || requested) return
    setSelection(undefined)
    setRequested(true)
  }, [primaryUrl, requested])
  const stop = useCallback(() => setRequested(false), [])

  const iframeProps = useMemo<ArtworkIframeProps>(
    () => ({
      title: token.name ?? "artwork",
      src,
      sandbox: ARTWORK_IFRAME_SANDBOX,
      allow: ARTWORK_IFRAME_ALLOW,
    }),
    [src, token.name],
  )

  return { status, playing, failed, play, stop, iframeProps }
}

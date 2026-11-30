import type { ChainId, WhitehashClient } from "@whitehash/chain-reader"
import { type Ref, type RefCallback, useCallback, useMemo, useState } from "react"
import { useWhitehash } from "./context.js"

export interface UseGatewayImageOptions {
  client?: WhitehashClient
  ref?: Ref<HTMLImageElement>
}

/** Resolve an image and advance through configured IPFS gateways on error. */
export function useGatewayImage(
  uri: string | null,
  chain: ChainId,
  options: UseGatewayImageOptions = {},
) {
  const context = useWhitehash()
  const client = options.client ?? context.client
  const configKey = `${client.config.resolver.ipfsGateways.join(",")}|${JSON.stringify(client.config.resolver.onchfs)}`
  const urls = useMemo(
    () => (uri ? client.resolveUriAll(uri, { chain }) : []),
    [chain, client, configKey, uri],
  )
  const [failure, setFailure] = useState<{ urls: string[]; index: number }>()
  const index = failure?.urls === urls ? failure.index : 0
  const onError = useCallback(() => {
    setFailure(previous =>
      previous?.urls === urls && previous.index > index ? previous : { urls, index: index + 1 },
    )
  }, [index, urls])
  const { ref: externalRef } = options
  const ref: RefCallback<HTMLImageElement> = useCallback(
    (image: HTMLImageElement | null) => {
      // A server-rendered image can fail before React attaches onError.
      if (image?.complete && image.naturalWidth === 0) onError()
      if (typeof externalRef === "function") return externalRef(image)
      if (externalRef) externalRef.current = image
    },
    [externalRef, onError],
  )
  return {
    src: urls[index],
    ref,
    onError,
    failed: urls.length === 0 || index >= urls.length,
  }
}

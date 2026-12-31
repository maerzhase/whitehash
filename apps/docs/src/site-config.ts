import type { WhitehashProviderConfig } from "@whitehash/react"
import { DEFAULT_IPFS_GATEWAYS } from "@whitehash/resolve"

export const siteConfig: WhitehashProviderConfig = {
  resolver: {
    ipfsGateways: [...DEFAULT_IPFS_GATEWAYS],
  },
}

export const docsConfig: WhitehashProviderConfig = {
  resolver: {
    ...siteConfig.resolver,
    onchfs: { mode: "service-worker" },
  },
}

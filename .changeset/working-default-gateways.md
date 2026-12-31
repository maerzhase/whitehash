---
"@whitehash/resolve": patch
"@whitehash/chain-reader": patch
"@whitehash/react": patch
"@whitehash/archive": patch
---

Load artwork, images, metadata, and archives through ipfs.orbitor.dev and eu.orbitor.dev by default. The previous defaults, ipfs.io and dweb.link, no longer serve content to apps. If your configuration names either of them in `ipfsGateways`, replace it with a gateway that still serves app traffic.

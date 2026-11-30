---
"@whitehash/react": patch
"@whitehash/ui": patch
---

Try alternate IPFS gateways when a live artwork URL fails its availability check. Keep the preview visible during the check and allow viewers to retry if all gateways fail.

Recover captured previews that fail to load before React hydrates the page.

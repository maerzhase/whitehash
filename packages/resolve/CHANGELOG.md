# @whitehash/resolve

## 0.0.6

### Patch Changes

- 774e73a: Publish from GitHub Actions through npm trusted publishing, without a stored npm token. The code is unchanged.
- Updated dependencies [774e73a]
  - @whitehash/core@0.0.5

## 0.0.5

### Patch Changes

- Updated dependencies [a404cd3]
  - @whitehash/core@0.0.4

## 0.0.4

### Patch Changes

- Updated dependencies [639f621]
  - @whitehash/core@0.0.3

## 0.0.3

### Patch Changes

- 9140f7a: Load artwork, images, metadata, and archives through ipfs.orbitor.dev and eu.orbitor.dev by default. The previous defaults, ipfs.io and dweb.link, no longer serve content to apps. If your configuration names either of them in `ipfsGateways`, replace it with a gateway that still serves app traffic.

## 0.0.2

### Patch Changes

- Updated dependencies [0b94615]
  - @whitehash/core@0.0.2

## 0.0.1

### Patch Changes

- 8171937: Add a dependency-free shared core package and consolidate chain IDs, labels, aliases,
  URL slugs, onchfs network metadata, RPC defaults, token contracts, capture settings,
  resolver response shapes, and artwork iframe policies across the monorepo. Existing
  higher-level package entry points keep compatibility re-exports.
- 7087678: Add `@whitehash/resolve`: dependency-free URI resolution for IPFS, onchfs, and inline
  URIs, with query/fragment preservation and gateway-fallback fetching.
- 8224867: Complete package documentation, semver guidance, ESM exports metadata, peer ranges, and
  packed-artifact readiness for the initial maintainer-controlled release.
- 4134600: Add same-origin, proxy-free onchfs resolution through a browser service worker and make
  it the docs app default. The service-worker mode is chain-scoped so identical content
  identifiers resolve against the correct public network; explicit proxy and disabled
  modes remain available. Rename the live-view state from proxy-specific wording to the
  resolver-neutral `needs-onchfs`, and update React/UI consumers accordingly.
- 21f922e: Finish the docs migration to a statically exported Next.js app. Documentation-only
  chrome now stays app-local so `prism-react-renderer` is not inherited by UI consumers,
  and IPFS gateway normalization accepts both gateway roots and `/ipfs/` API roots.
- Updated dependencies [8171937]
  - @whitehash/core@0.0.1

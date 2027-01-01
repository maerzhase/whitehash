# @whitehash/archive

## 0.0.11

### Patch Changes

- 2bed55e: Handle untrusted artwork more strictly:

  - `@whitehash/capture` compares each `allowlist` entry with the exact origin and the normalized path, and applies the list to redirects and later page navigations. If your artwork gateway redirects to another address, add that address to the list. Entries must be full URLs, so a bare `https://` no longer allows every site.
  - `@whitehash/runtime` ignores messages that do not come from the artwork's own window, and malformed ones no longer stop the controller.
  - `@whitehash/archive` also checks artwork files named `integrity.json` and rejects links inside an archive. An older archive that contains either needs to be recreated to pass verification.
  - `@whitehash/onchfs-proxy` passes on only the artwork headers it needs, refuses service worker scripts, and keeps scripts out of shared caches.

- Updated dependencies [774e73a]
- Updated dependencies [77fc02f]
  - @whitehash/core@0.0.5
  - @whitehash/onchfs-sw@0.0.5
  - @whitehash/resolve@0.0.6
  - @whitehash/chain-reader@0.0.9
  - @whitehash/market@0.0.6

## 0.0.10

### Patch Changes

- 85ffcea: Check every artwork file path before writing it, and refuse to archive a token whose paths point outside the archive folder. Updating is recommended for everyone who archives tokens they did not create.

## 0.0.9

### Patch Changes

- 65fa244: Read Ethereum and Base wallets from Node with the default settings. Public indexers and historical log queries refuse most clients outside a browser, so these lookups failed. They now fall back to current contract state, which every keyless RPC serves.

  Include open form projects on Base, such as SPACE WANDERER, in wallet lookups. Open form tokens whose metadata is offline are rebuilt from their contract and the project metadata on IPFS.

  `evm.ownershipSource: "rpc"` now reads contract state instead of scanning `Transfer` logs, and `evm.logChunkSize` no longer affects it. Set `evm.maxBlock` to keep the log scan. Collections in `evm.snapshot` are now added to the ones the factories list, instead of replacing the bundled list. The RPC must accept `eth_call` without a recipient address.

- Updated dependencies [65fa244]
  - @whitehash/chain-reader@0.0.8
  - @whitehash/market@0.0.5

## 0.0.8

### Patch Changes

- Updated dependencies [a404cd3]
  - @whitehash/core@0.0.4
  - @whitehash/chain-reader@0.0.7
  - @whitehash/onchfs-sw@0.0.4
  - @whitehash/market@0.0.4
  - @whitehash/resolve@0.0.5

## 0.0.7

### Patch Changes

- 639f621: Recover Ethereum and Base tokens from contract state when their metadata is offline. The seed, fx(params), and on-chain generator are rebuilt so the artwork renders and archives again, and the token is marked `recoveredFrom: "contract"`. Tokens whose contract does not reference the generator code recover only their name and seed.

  Archive on-chain Ethereum and Base artwork from its exact directory listing. Earlier archives of such artwork could miss files loaded at runtime while still verifying as intact, so re-create them.

  Add a repeatable `--gateway <url>` option to the archive CLI.

  Behavior change: `getWalletTokens()` now rejects when none of the requested chains could be read, instead of resolving to an empty array. `useWalletTokens` shows that chain with an `error` status and no longer caches the failure as an empty wallet. Direct callers should handle the rejection. Partial failures still resolve and are reported through `onProgress`, now with an `error` field.

- Updated dependencies [639f621]
  - @whitehash/core@0.0.3
  - @whitehash/chain-reader@0.0.6
  - @whitehash/market@0.0.3
  - @whitehash/onchfs-sw@0.0.3
  - @whitehash/resolve@0.0.4

## 0.0.6

### Patch Changes

- 9140f7a: Load artwork, images, metadata, and archives through ipfs.orbitor.dev and eu.orbitor.dev by default. The previous defaults, ipfs.io and dweb.link, no longer serve content to apps. If your configuration names either of them in `ipfsGateways`, replace it with a gateway that still serves app traffic.
- Updated dependencies [9140f7a]
  - @whitehash/resolve@0.0.3
  - @whitehash/chain-reader@0.0.5
  - @whitehash/market@0.0.2

## 0.0.5

### Patch Changes

- 46a1c76: Add on-demand per-project market history indexing, and the parts to display it.

  `@whitehash/market` backfills a project's listings, offers, sales, and mints from
  public infrastructure: TzKT on Tezos, and on Ethereum and Base the collection's
  own transfers plus the Seaport and minter logs in those transactions, matched by
  event signature so no marketplace or minter address is hardcoded. Active listings
  are unavailable on EVM, where fxhash listings are signed off-chain. It computes
  fxhash-compatible statistics and reads/writes portable
  `whitehash-market-index@1` artifacts with resume heights. The SQLite converter is
  a separate `@whitehash/market/sqlite` entry point, so a bundle that only reads
  stats never pulls in its WebAssembly SQLite build.

  Tezos token discovery is exact: it reads the project's gentk mint operations,
  which record `issuer_id` and `token_id`, so the token set is every token the
  project minted on whichever gentk contract it landed, rather than iterations
  whose names match a prefix.

  `@whitehash/ui` gains the `MarketStats` compound (tiles, floor and volume charts,
  event history; its event table labels the two parties Seller and Buyer, since
  most rows are order lifecycle rather than a transfer) and `@whitehash/react` gains `useMarketIndex`, which loads an
  artifact from a URL, from a keyed loader for any other transport, or from an
  index already in memory. The archive CLI gains a `market` command with incremental
  `--update` runs, live single-line progress, and `--resolver fxhash` for project
  slugs. An unknown subcommand now reports itself instead of being parsed as a
  wallet address.

  `@whitehash/chain-reader` newly exports the `tzktFetch`, `tzktBaseUrl`,
  `bsFetch`, `blockscoutBaseUrl`, `getLogsAdaptive`, `makeEvmPublicClient`,
  `indexedProjectMetadata`, and `isIndexedProjectMetadata` primitives, and
  Blockscout requests now back off on rate limits instead of giving up.

- Updated dependencies [46a1c76]
  - @whitehash/market@0.0.1
  - @whitehash/chain-reader@0.0.4

## 0.0.4

### Patch Changes

- 0b94615: Make the archive CLI launch correctly when invoked through package-manager binaries such as `npx`.
- 0b94615: Use current public Tezos RPC endpoints so onchfs artwork archives continue to resolve after the retired ECAD endpoints shut down.
- Updated dependencies [0b94615]
  - @whitehash/core@0.0.2
  - @whitehash/onchfs-sw@0.0.2
  - @whitehash/chain-reader@0.0.3
  - @whitehash/resolve@0.0.2

## 0.0.3

### Patch Changes

- 2ad3920: Make the archive CLI launch correctly when invoked through package-manager binaries such as `npx`.

## 0.0.2

### Patch Changes

- e64be2a: Make archive verification output easier to understand, with plain-language success
  summaries and actionable guidance for local integrity mismatches.
- e64be2a: Add opt-in onchain archive verification that compares recorded token state with current
  public chain data while preserving the existing deterministic offline verifier.
- f879b13: Archive one fxhash token from an identity-bearing URL as either a verified offline
  folder or portable JSON index, with optional hosted resolution for slug-only iteration
  links.
- Updated dependencies [f879b13]
- Updated dependencies [915d5a9]
  - @whitehash/chain-reader@0.0.2

## 0.0.1

### Patch Changes

- 8171937: Add a dependency-free shared core package and consolidate chain IDs, labels, aliases,
  URL slugs, onchfs network metadata, RPC defaults, token contracts, capture settings,
  resolver response shapes, and artwork iframe policies across the monorepo. Existing
  higher-level package entry points keep compatibility re-exports.
- e271919: Add the wallet-to-offline-folder archive CLI. It discovers normalized tokens through the
  public chain reader, downloads IPFS generator DAGs as trustless-gateway CAR files,
  verifies every SHA-256 multihash before extracting UnixFS, reads onchfs generators
  directly from public chains, preserves metadata and previews, and emits local replay
  wrappers plus integrity manifests. The initial release deliberately implements the CAR
  and UnixFS verification boundary locally so archiving does not add an unreviewed or
  network-fetched dependency during the unattended run.
- e20f2f6: Add portable, versioned project iteration and single-token indexes with normalized
  display data, original token metadata, direct property access, JSON validation,
  and complete paginated project discovery.

  Use one shared normalized project summary in both formats. Single-token indexes
  enrich EVM collection metadata directly and resolve Tezos parent projects from
  gentk contract storage while representing unavailable fields explicitly as null.

  Normalize published fxhash capture settings on every project summary. Tezos
  single-token indexing follows the gentk token_data issuer ID back to the parent
  project so capture mode, trigger, GPU, resolution, selector, delay, and GIF
  timing data are available without an fxhash-hosted API.

  Add the focused `project`, `token`, `wallet`, and `verify` commands while retaining
  earlier implicit forms as compatibility aliases. Project indexing includes an EVM RPC
  mode that probes fxhash collection supply and token-ID boundaries before falling back
  to canonical mint events.

  Document project and token indexing, demonstrate both index formats through the existing
  Artwork component, and cover direct chain refreshes and offline archives in the docs app.

  Add a focused `useToken` React hook for loading and refreshing a single token index entry.
  Remove the public `TokenGrid` layout helper from the UI package so integrators compose
  token layouts from `Card` and `Artwork`, while gallery components retain their internal
  responsive grid.

- Updated dependencies [375274a]
- Updated dependencies [8171937]
- Updated dependencies [e20f2f6]
- Updated dependencies [236bf6d]
- Updated dependencies [7087678]
- Updated dependencies [7087678]
- Updated dependencies [6ab6977]
- Updated dependencies [8224867]
- Updated dependencies [4ac2f08]
- Updated dependencies [4134600]
- Updated dependencies [e20f2f6]
- Updated dependencies [291e948]
- Updated dependencies [21f922e]
  - @whitehash/chain-reader@0.0.1
  - @whitehash/core@0.0.1
  - @whitehash/onchfs-sw@0.0.1
  - @whitehash/resolve@0.0.1

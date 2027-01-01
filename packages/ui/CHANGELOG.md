# @whitehash/ui

## 0.0.11

### Patch Changes

- 77fc02f: Update runtime dependencies to current releases, and allow Puppeteer 26 for captures. `@whitehash/ui` now uses the renamed stable `@base-ui/react` package.

  `ToggleGroup` keyboard navigation follows the new Base UI: Home and End now jump to the first and last item, and the up and down arrows no longer move focus in its horizontal layout. Left and right arrows work as before.

- Updated dependencies [774e73a]
- Updated dependencies [77fc02f]
  - @whitehash/core@0.0.5
  - @whitehash/chain-reader@0.0.9
  - @whitehash/market@0.0.6
  - @whitehash/react@0.0.10

## 0.0.10

### Patch Changes

- Updated dependencies [65fa244]
  - @whitehash/chain-reader@0.0.8
  - @whitehash/react@0.0.9
  - @whitehash/market@0.0.5

## 0.0.9

### Patch Changes

- Updated dependencies [a404cd3]
  - @whitehash/core@0.0.4
  - @whitehash/chain-reader@0.0.7
  - @whitehash/market@0.0.4
  - @whitehash/react@0.0.8

## 0.0.8

### Patch Changes

- Updated dependencies [639f621]
  - @whitehash/core@0.0.3
  - @whitehash/chain-reader@0.0.6
  - @whitehash/react@0.0.7
  - @whitehash/market@0.0.3

## 0.0.7

### Patch Changes

- Updated dependencies [9140f7a]
  - @whitehash/chain-reader@0.0.5
  - @whitehash/react@0.0.6
  - @whitehash/market@0.0.2

## 0.0.6

### Patch Changes

- e42053d: Try alternate IPFS gateways when a live artwork URL fails its availability check. Keep the preview visible during the check and allow viewers to retry if all gateways fail.

  Recover captured previews that fail to load before React hydrates the page.

- Updated dependencies [e42053d]
  - @whitehash/react@0.0.5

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
  - @whitehash/react@0.0.4

## 0.0.4

### Patch Changes

- Updated dependencies [0b94615]
  - @whitehash/core@0.0.2
  - @whitehash/chain-reader@0.0.3
  - @whitehash/react@0.0.3

## 0.0.3

### Patch Changes

- 94fe0b6: Add a Base UI-backed Tooltip compound with shared delays, accessible triggers, collision-aware positioning, and styled content.

## 0.0.2

### Patch Changes

- Updated dependencies [f879b13]
- Updated dependencies [915d5a9]
  - @whitehash/chain-reader@0.0.2
  - @whitehash/react@0.0.2

## 0.0.1

### Patch Changes

- 8171937: Add a dependency-free shared core package and consolidate chain IDs, labels, aliases,
  URL slugs, onchfs network metadata, RPC defaults, token contracts, capture settings,
  resolver response shapes, and artwork iframe policies across the monorepo. Existing
  higher-level package entry points keep compatibility re-exports.
- a444676: Add `@whitehash/ui`, a composable design system built on Base UI + Tailwind v4: Button
  (with `useRender` slot), presentational Card compound, Badge, segmented ToggleGroup,
  form-agnostic Field/Input/Textarea, and feedback primitives, over a semantic token theme.
  Migrate the whole viewer to it (Tailwind v4 via `@tailwindcss/vite`, hand-rolled CSS
  removed) so the app is business logic composing components, and give it a light restyle
  (refined gallery-dark palette, logo hero).
- f1d523c: Publish the complete whitehash design system: compound artwork and token components,
  wallet/project gallery blocks, address search, and dual precompiled/Tailwind-v4 styles.
- 35278e6: Add the package-owned documentation chrome and convert the viewer into a fully static,
  docs-first site with per-API live demos, guides, and preserved gallery showcases.
- 8224867: Complete package documentation, semver guidance, ESM exports metadata, peer ranges, and
  packed-artifact readiness for the initial maintainer-controlled release.
- 4ac2f08: Redesign the pre-release API around five first-glimpse quickstarts.

  - Keep `useProjects(options)` and `useProject(ref, options)` as parallel hooks because
    browsing a pageable collection and reading one project plus its iterations are
    different data lifecycles; make the distinction obvious with an object argument for
    the list and a typed ref for the detail hook.
  - Remove `useEvmProjectCard` and all chain-named public readers. `useProjects` now emits
    discovered projects immediately and progressively hydrates missing name, supply, and
    preview fields through the universal `client.getProject(ref)` method.
  - Replace opaque project strings and token coordinates with `ProjectRef` and `TokenRef`.
    Add `parseRef`, `formatRef`, `resolveInput`, `tokenRef`, `shortAddress`, and
    `projectLabel` so routes and paste inputs share one documented reference story.
  - Remove `TokenCard`. The canonical token card is the composable `Card` + `Artwork`
    recipe; `TokenGrid` remains only as a responsive layout/loading utility, while gallery
    blocks retain one-line convenience.
  - Make the framework-free client infer mainnet wallet chains by address, accept typed
    refs for project/direct-token reads, and expose only universal method names. The docs
    search now routes addresses, refs, common artwork URLs, and CIDs through `resolveInput`.

- 4134600: Add same-origin, proxy-free onchfs resolution through a browser service worker and make
  it the docs app default. The service-worker mode is chain-scoped so identical content
  identifiers resolve against the correct public network; explicit proxy and disabled
  modes remain available. Rename the live-view state from proxy-specific wording to the
  resolver-neutral `needs-onchfs`, and update React/UI consumers accordingly.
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

- f59d7e8: Rework navigation: the project browser is now the home page, and wallet lookup is a
  spotlight-style search dialog opened from the nav ("Search wallet") or a keyboard
  shortcut (Cmd/Ctrl+K or "/"). Add a Dialog primitive to @whitehash/ui (Base UI Dialog:
  focus trap, scroll lock, dismissal, animated backdrop/popup). The browse surface is kept
  mounted across navigation so its filters, loaded projects, and scroll position survive
  drilling into a project and back (with manual scroll restoration taking over from the
  browser's).
- 21f922e: Finish the docs migration to a statically exported Next.js app. Documentation-only
  chrome now stays app-local so `prism-react-renderer` is not inherited by UI consumers,
  and IPFS gateway normalization accepts both gateway roots and `/ipfs/` API roots.
- Updated dependencies [375274a]
- Updated dependencies [8171937]
- Updated dependencies [e20f2f6]
- Updated dependencies [236bf6d]
- Updated dependencies [7087678]
- Updated dependencies [6ab6977]
- Updated dependencies [8224867]
- Updated dependencies [4ac2f08]
- Updated dependencies [4134600]
- Updated dependencies [e20f2f6]
- Updated dependencies [291e948]
  - @whitehash/chain-reader@0.0.1
  - @whitehash/core@0.0.1
  - @whitehash/react@0.0.1

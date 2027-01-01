# @whitehash/market

## 0.0.6

### Patch Changes

- 77fc02f: Update runtime dependencies to current releases, and allow Puppeteer 26 for captures. `@whitehash/ui` now uses the renamed stable `@base-ui/react` package.

  `ToggleGroup` keyboard navigation follows the new Base UI: Home and End now jump to the first and last item, and the up and down arrows no longer move focus in its horizontal layout. Left and right arrows work as before.

- Updated dependencies [774e73a]
- Updated dependencies [77fc02f]
  - @whitehash/core@0.0.5
  - @whitehash/chain-reader@0.0.9

## 0.0.5

### Patch Changes

- Updated dependencies [65fa244]
  - @whitehash/chain-reader@0.0.8

## 0.0.4

### Patch Changes

- Updated dependencies [a404cd3]
  - @whitehash/core@0.0.4
  - @whitehash/chain-reader@0.0.7

## 0.0.3

### Patch Changes

- Updated dependencies [639f621]
  - @whitehash/core@0.0.3
  - @whitehash/chain-reader@0.0.6

## 0.0.2

### Patch Changes

- Updated dependencies [9140f7a]
  - @whitehash/chain-reader@0.0.5

## 0.0.1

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
  - @whitehash/chain-reader@0.0.4

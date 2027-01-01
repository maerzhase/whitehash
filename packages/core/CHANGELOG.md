# @whitehash/core

## 0.0.5

### Patch Changes

- 774e73a: Publish from GitHub Actions through npm trusted publishing, without a stored npm token. The code is unchanged.

## 0.0.4

### Patch Changes

- a404cd3: Replace default RPCs that stopped responding. Ethereum now uses `ethereum-rpc.publicnode.com` and `mainnet.gateway.tenderly.co`, and Sepolia uses `ethereum-sepolia-rpc.publicnode.com` and `sepolia.gateway.tenderly.co`. Apps that restrict outgoing requests, for example with a `connect-src` policy, need to allow the new hosts.

  Ship populated Ethereum and Base collection snapshots. They were empty before, so a JSON-RPC wallet scan had to rediscover every collection first.

## 0.0.3

### Patch Changes

- 639f621: Recover Ethereum and Base tokens from contract state when their metadata is offline. The seed, fx(params), and on-chain generator are rebuilt so the artwork renders and archives again, and the token is marked `recoveredFrom: "contract"`. Tokens whose contract does not reference the generator code recover only their name and seed.

  Archive on-chain Ethereum and Base artwork from its exact directory listing. Earlier archives of such artwork could miss files loaded at runtime while still verifying as intact, so re-create them.

  Add a repeatable `--gateway <url>` option to the archive CLI.

  Behavior change: `getWalletTokens()` now rejects when none of the requested chains could be read, instead of resolving to an empty array. `useWalletTokens` shows that chain with an `error` status and no longer caches the failure as an empty wallet. Direct callers should handle the rejection. Partial failures still resolve and are reported through `onProgress`, now with an `error` field.

## 0.0.2

### Patch Changes

- 0b94615: Use current public Tezos RPC endpoints so onchfs artwork archives continue to resolve after the retired ECAD endpoints shut down.

## 0.0.1

### Patch Changes

- 8171937: Add a dependency-free shared core package and consolidate chain IDs, labels, aliases,
  URL slugs, onchfs network metadata, RPC defaults, token contracts, capture settings,
  resolver response shapes, and artwork iframe policies across the monorepo. Existing
  higher-level package entry points keep compatibility re-exports.

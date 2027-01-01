# @whitehash/runtime

## 0.0.5

### Patch Changes

- 2bed55e: Handle untrusted artwork more strictly:

  - `@whitehash/capture` compares each `allowlist` entry with the exact origin and the normalized path, and applies the list to redirects and later page navigations. If your artwork gateway redirects to another address, add that address to the list. Entries must be full URLs, so a bare `https://` no longer allows every site.
  - `@whitehash/runtime` ignores messages that do not come from the artwork's own window, and malformed ones no longer stop the controller.
  - `@whitehash/archive` also checks artwork files named `integrity.json` and rejects links inside an archive. An older archive that contains either needs to be recreated to pass verification.
  - `@whitehash/onchfs-proxy` passes on only the artwork headers it needs, refuses service worker scripts, and keeps scripts out of shared caches.

- 77fc02f: Update runtime dependencies to current releases, and allow Puppeteer 26 for captures. `@whitehash/ui` now uses the renamed stable `@base-ui/react` package.

  `ToggleGroup` keyboard navigation follows the new Base UI: Home and End now jump to the first and last item, and the up and down arrows no longer move focus in its horizontal layout. Left and right arrows work as before.

- Updated dependencies [774e73a]
  - @whitehash/core@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [a404cd3]
  - @whitehash/core@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [639f621]
  - @whitehash/core@0.0.3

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
- 4cdb273: Add the framework-free artwork runtime and optional React subpath. The public connector
  requires caller-owned URI resolution, deliberately removing fxhash-hosted defaults;
  controllers can edit serialized parameters, change seeds, and synchronize an isolated
  iframe. Add a token-level Explore experience and variations guide to the static docs.
- a176c14: Fix runtime parameter consolidation so supplied values are honored without mutating
  the caller's parameter definitions.
- Updated dependencies [8171937]
  - @whitehash/core@0.0.1

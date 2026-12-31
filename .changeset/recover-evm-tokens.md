---
"@whitehash/core": patch
"@whitehash/chain-reader": patch
"@whitehash/archive": patch
"@whitehash/react": patch
---

Recover Ethereum and Base tokens from contract state when their metadata is offline. The seed, fx(params), and on-chain generator are rebuilt so the artwork renders and archives again, and the token is marked `recoveredFrom: "contract"`. Tokens whose contract does not reference the generator code recover only their name and seed.

Archive on-chain Ethereum and Base artwork from its exact directory listing. Earlier archives of such artwork could miss files loaded at runtime while still verifying as intact, so re-create them.

Add a repeatable `--gateway <url>` option to the archive CLI.

Behavior change: `getWalletTokens()` now rejects when none of the requested chains could be read, instead of resolving to an empty array. `useWalletTokens` shows that chain with an `error` status and no longer caches the failure as an empty wallet. Direct callers should handle the rejection. Partial failures still resolve and are reported through `onProgress`, now with an `error` field.

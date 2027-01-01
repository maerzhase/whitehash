---
"@whitehash/archive": patch
"@whitehash/chain-reader": patch
"@whitehash/core": patch
---

Archive whole projects, and finish archives even when some artworks cannot be saved:

- `whitehash-archive project <id> --offline` downloads every iteration into an offline gallery. Iterations share one copy of the generator code. Without `--offline`, the command still writes the JSON index. The same is available as `archiveProject()`.
- An artwork that cannot be saved no longer stops a wallet archive. It is skipped and listed at the end with the reason, in the terminal, the gallery, and the manifest. `archiveWallets()` therefore resolves with a partial archive where it used to reject; check `incomplete` in its result. The command still exits with an error when something failed.
- Running the same command again continues an interrupted run and retries what failed. Saved artworks are checked and kept instead of downloaded again, and damaged ones are replaced.
- `verify` reports an archive that lacks artworks as incomplete and exits with an error. It refuses an archive whose last run was interrupted.
- Downloads that stop sending data time out, and requests wait when a gateway asks to slow down.
- Artwork that merely links to a website can now be archived. Tokens that are not revealed yet are no longer saved with their placeholder artwork.

`@whitehash/chain-reader` adds `readProjectTokens()`, which reads every iteration of a project and names those it could not read. Listing an EVM project over RPC no longer misses tokens after others were burned, Tezos tokens whose reveal TzKT missed are read from the contract, and a failed TzKT page now rejects instead of ending the listing early. Recovered tokens carry `generatorUnread` when the document naming their code could not be loaded.

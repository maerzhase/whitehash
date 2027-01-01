# @whitehash/archive

Preserve an fxhash artwork without relying on a hosted platform. Paste an identity-bearing
token URL to create a verified, self-contained offline archive:

```bash
npx @whitehash/archive \
  "https://www.fxhash.xyz/gentk/KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE-16333"
```

The default output is `whitehash-token-16333/`, containing the artwork bytes, raw
metadata, available images, integrity hashes, an offline wrapper, and a top-level
gallery. To write the existing lightweight normalized JSON for a hosted website instead:

```bash
npx @whitehash/archive \
  "https://www.fxhash.xyz/gentk/KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE-16333" \
  --json \
  --out ./public/token.json
```

`--json` produces `whitehash-token-index@1`; it is not an offline copy of the artwork
bytes. Identity-bearing URLs are parsed locally, and token data is read through public
chain and content-addressed infrastructure without an fxhash-hosted endpoint. EVM
combined-ID URLs require `--chain base` or `--chain ethereum`. Slug-only fxhash URLs
can be resolved as an explicit hosted convenience while fxhash's service is available:

```bash
npx @whitehash/archive \
  "https://fxhash.xyz/iteration/monogrid-1.1-ce-256" \
  --resolver fxhash
```

The CLI reports that it is contacting fxhash, queries its public GraphQL API first,
and falls back to the iteration page data. It extracts only the on-chain chain,
contract, and token ID, then runs the ordinary verified archive pipeline. The resulting
folder is fully offline, but this initial slug lookup depends on the current fxhash
service; the page fallback can also be blocked by its browser security checkpoint.
Without `--resolver fxhash`, slug-only URLs remain rejected. Identity-bearing URLs
never use this hosted path.

The explicit spelling is also available:

```bash
npx @whitehash/archive save \
  "token/tezos:mainnet/KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE/16333"
```

The resolver also works with `--json` and accepts `--out` normally:

```bash
npx @whitehash/archive \
  "https://fxhash.xyz/iteration/monogrid-1.1-ce-256" \
  --resolver fxhash \
  --json \
  --out ./public/token.json
```

## Use your own IPFS gateway

Every command that reads artwork or metadata accepts `--gateway <url>`, which replaces the
default public gateways. Repeat it to add fallbacks in order. Archiving needs a gateway
that serves CAR files.

```bash
npx @whitehash/archive \
  "https://www.fxhash.xyz/gentk/KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE-16333" \
  --gateway http://localhost:8080 \
  --gateway https://ipfs.filebase.io
```

## Choose a task

For one project, write a portable JSON index:

```bash
npx @whitehash/archive project v2:13944
```

To keep all of a project's artwork instead, download it into an offline gallery:

```bash
npx @whitehash/archive project v2:13944 --offline
```

For one token, write a smaller portable JSON index:

```bash
npx @whitehash/archive token \
  KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE 16333
```

For artwork owned by a wallet, create a complete offline gallery:

```bash
npx @whitehash/archive wallet tz1… --out ./whitehash-archive
```

Run the CLI without arguments whenever you need to see these starting points again:

```bash
npx @whitehash/archive
npx @whitehash/archive help save
npx @whitehash/archive help project
npx @whitehash/archive help token
npx @whitehash/archive help wallet
```

## Index a project

Build one portable JSON file containing normalized project metadata and every discovered
minted iteration:

```bash
npx @whitehash/archive project \
  v2:13944 \
  --out ./public/project-index.json
```

The output uses the versioned `whitehash-project-index@1` format. Its normalized
`project` object has the same shape as token-index project metadata. Each iteration includes
its canonical chain, contract, token ID, seed, artifact and preview URIs, assignment
state, normalized attributes, and original token metadata for fields such as fx(params)
that may not be normalized yet. The project reader's provider envelope is omitted.
The project summary includes normalized `captureSettings` whenever the published
project metadata contains fxhash capture configuration.
Consumers can render directly from the JSON or pass its token identity to
`client.getToken()` for a fresh chain read.

Use `--page-size <n>` to tune discovery requests. The command follows every continuation
cursor by default; its progress output compares discovered iterations with the project's
on-chain minted count when that count is available.

For an EVM project, add `--direct` to bypass Blockscout iteration discovery. The
reader probes the deployed fxhash collection's supply and token-ID boundaries, builds
the verified zero- or one-based range, then hydrates those identities through on-chain
`tokenURI` calls. A canonical `Transfer(0x0, owner, tokenId)` scan remains the fallback
for a non-sequential contract:

```bash
npx @whitehash/archive project \
  base:0x50c04A6B066d659Fe2F66F6388Cf8dD394036632 \
  --direct \
  --out ./public/dom2.json
```

Full chain IDs such as `tezos:mainnet` and `eip155:8453` are accepted alongside the
aliases. Existing serialized refs such as `project/tezos:mainnet/v2:13944` also remain
valid, but they are primarily intended for routes and persisted identifiers.

## Archive a project

Add `--offline` to download every iteration of a project instead of writing the index:

```bash
npx @whitehash/archive project v2:13944 --offline
npx @whitehash/archive project \
  base:0x50c04A6B066d659Fe2F66F6388Cf8dD394036632 \
  --offline \
  --out ./dom2
```

The default output is `whitehash-project-<id>/`. It is the same kind of archive that
`wallet` makes, and it can be skipped, continued, and verified in the same way. One thing
differs: iterations of a project usually run the same code with another seed, so that code
is downloaded once and kept in `generators/`. Keep the folder together, because the token
pages need it. Verify it with version 0.0.12 or newer; older ones do not know this layout. The earliest Tezos projects stored a separate folder for every token.
There, only the files that differ are downloaded again, and identical files share their
disk space where the file system allows it. Copying such an archive to another disk can
make it larger.

Iterations come from the contracts, not just from an indexer's list, so the command can
name those it could not read. It works without Blockscout. `--limit <n>` saves the first
n iterations and marks the archive as incomplete.

## Backfill market history

Build a project's complete market history — listings, offers, sales, and mints — from
public infrastructure, with derived statistics:

```bash
npx @whitehash/archive market v2:13944
```

This writes a versioned `whitehash-market-index@1` JSON file plus a queryable SQLite
sibling (skip it with `--json-only`). The stats follow the fxhash definitions: floor,
median, and listed count come from currently active listings; volumes are cumulative
primary/secondary buckets with period-over-period changes; a daily floor/volume series
is included for charting. Load the JSON with `parseMarketIndex()` from
`@whitehash/market`, or open the SQLite file with any SQLite tooling.

A backfill can take minutes on a large project. Progress is reported live on a
single line in a terminal, and as one line per step when the output is piped or
redirected, so CI logs stay complete.

Artifacts embed per-chain resume cursors, so re-runs are incremental:

```bash
npx @whitehash/archive market v2:13944 --update market-index-v2-13944.json
```

On Tezos the full order book plus mints are recovered from TzKT (marketplace v1 and
v2). On Ethereum and Base sales and mints are recovered but active listings are not,
because fxhash listings there are signed off-chain. Both are discovered through the
collection's transfers (Blockscout by default, trustless RPC scan as fallback) and
decoded by event signature, so any Seaport version and other Seaport-based
marketplaces such as OpenSea are covered too:

```bash
npx @whitehash/archive market base:0x50c04A6B066d659Fe2F66F6388Cf8dD394036632
```

EVM discovery uses Blockscout by default because it needs no archive access.
Public Blockscout instances rate-limit sustained use; requests back off and
retry, and a persistent failure falls back to a JSON-RPC log scan. That scan
needs an archive-capable RPC — several public endpoints reject deep
`eth_getLogs` queries — so configure one for large collections, or pass
`--source blockscout` to fail instead of falling back.

Only Seaport fills are decoded, so sales settled on non-Seaport venues are absent,
while Seaport sales on other marketplaces (OpenSea and friends) are included. A mint
with no purchase log in its transaction is skipped rather than priced from the
transaction value, which leaves out owner mints, airdrops and ticket redemptions.
On one Ethereum collection, every sale and every one of its 512 mints matched
fxhash's own index to the wei.

## Index a token

Build a portable `whitehash-token-index@1` JSON file from a contract and token ID:

```bash
npx @whitehash/archive token \
  KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE 16333 \
  --out ./public/token-index.json
```

Tezos `KT1` contracts imply mainnet. Prefix EVM contracts with `base:` or
`ethereum:`, or use `--chain` for a full chain ID. The JSON contains both a
normalized `project` summary and the complete normalized `token`. Tezos token
data resolves its parent issuer project, including normalized capture settings.
EVM capture settings remain `null` when public collection/token metadata does
not publish them. Consumers validate the
file with `parseTokenIndex()` and access the display-ready token directly as
`index.token`.

## Archive wallets

```bash
npx @whitehash/archive wallet tz1… --chains tezos --out ./whitehash-archive
npx @whitehash/archive wallet 0x… --chains ethereum,base --out ./whitehash-archive
```

The output contains a top-level `index.html` and `manifest.json`. Each token directory
contains raw `metadata.json`, recorded `provenance.json`, available preview images, an
`artifact/` tree, an integrity manifest, and a wrapper that replays
`artifact/index.html` with the token's original
query string and fragment. New manifests also retain the normalized iteration hash,
artifact/generator/metadata references, and reveal state observed while archiving so
that a later opt-in current-chain comparison has explicit evidence to compare. Serve the
folder from any static server or open the top-level index directly. No fxhash-hosted URL
is used.

Options:

- `--chains <ids>`: comma-separated chain IDs or `tezos`, `ethereum`, `base` aliases.
- `--out <dir>`: output directory (default `whitehash-archive`).
- `--limit <n>`: archive at most this many discovered tokens, useful for sampling.
- `--gateway <url>`: use this IPFS gateway instead of the defaults; repeatable.

If a chain cannot be read, the command warns that tokens may be missing, and keeps the
tokens an earlier run saved from it. It fails when nothing could be read, rather than
reporting an empty wallet.

### Artworks that cannot be saved

Real collections contain artworks whose files are gone, so one of them does not stop the
others. It is skipped, and the end of the run says what is missing and why:

```text
Archived 156 tokens to ./whitehash-archive

! The archive is incomplete:
  87 artworks: its files could not be downloaded from IPFS (no data for 30 seconds)
    Kraswerk #553, Kraswerk #554, Kraswerk #555, Kraswerk #556, Kraswerk #557, and 82 more

Run the same command again to retry. Artworks that are already saved are kept.
```

The gallery shows the same list, and `manifest.json` has all of it under `incomplete`. Each
skipped token has a `kind`: `failed` when something could not be read this time, `refused`
when its files cannot be archived safely or would not work offline, and `unavailable` when
no artwork was found for it, such as before a reveal. The command exits with an error if
anything failed or was refused, and if no artwork could be saved.

### Continue or repeat a run

Run the same command again after an interruption, or to retry what failed. Every saved
artwork is checked against its recorded hashes first. Intact ones are kept, including when
their source has since gone offline. Damaged and half-written ones are downloaded again.
Until a run into a folder has finished, the folder contains `.whitehash-unfinished/` and
`verify` refuses it.

Only one run can write to a folder at a time. Files that you add next to an artwork's own
are kept, and the next run records them, or your changes to them, so that `verify` accepts
them. Do not add files
inside an `artifact/` folder.

An artwork whose preview images did not load counts as saved, because it runs without
them. The next run asks for those images again.

When an Ethereum or Base token's metadata is offline, its seed and on-chain generator are
rebuilt from contract state. `metadata.json` is then `null`, and previews are missing.
Tokens whose contract does not reference the generator code are skipped.
On-chain (onchfs) artwork on these chains is copied from its exact directory listing.
On every chain, a token is refused if one of its file paths points outside its artwork folder.

The command never deletes its output directory. It replaces files it owns and preserves
unrelated files. Use one folder per wallet or project, because the gallery and manifest
list what the last command asked for. Publication is not enabled yet.

## Verify an archive

The ordinary verifier is deterministic and fully offline:

```bash
npx @whitehash/archive verify ./whitehash-archive
```

On success, the CLI explains what it checked in plain language:

```text
✓ Archive is intact
  1 token · 11 files checked
  Local hashes, files, references, and paths all passed.
```

If the archive lacks artworks, the result says so instead, lists them, and the command
exits with an error, even though the files that are there passed:

```text
! Archive is incomplete
  156 tokens · 1214 files checked. Those are intact, but this is missing:
  87 artworks: its files could not be downloaded from IPFS (no data for 30 seconds)
    Kraswerk #553, Kraswerk #554, Kraswerk #555, Kraswerk #556, Kraswerk #557, and 82 more
```

An archive made with `--limit` is also called incomplete, but without an error, because
the rest was left out on purpose. Archives made before version 0.0.12 do not record what
was skipped or which previews did not load, so they cannot be recognized as incomplete.

If a file no longer matches its recorded hash, verification names the folder and the
files to inspect. Restore them, or run the command that made the archive again.

It checks local integrity hashes, required files, complete local references, and path
safety. It does not contact a blockchain, verify ownership, authenticate a signature,
or prove what chain state existed when the archive was created.

Network-backed comparison is an explicit opt-in mode of the same command:

```bash
npx @whitehash/archive verify ./whitehash-archive --onchain
```

`verify --onchain` runs the offline verifier first, then reads every exact recorded
`chain`, `contract`, and `tokenId` through the existing Whitehash chain reader. It never
guesses an EVM chain. For new archives it compares the current normalized iteration
hash, artifact URI, generator URI, metadata URI, and reveal state with the archived
snapshot.

Results have deliberately narrow meanings:

- `MATCH`: current provider-observed identity and recorded state equal the snapshot.
- `MISMATCH`: the token is absent or current normalized state differs. Reveal and
  metadata/reference changes can be legitimate, so this does not itself imply fraud or
  local corruption.
- `UNAVAILABLE`: an RPC, indexer, or content provider failed; no conclusion is drawn.
- `UNVERIFIABLE`: a legacy archive has no normalized snapshot to compare.

The comparison is against current provider-observed state. Archives do not record a
canonical block/level and block hash, so historical verification at `createdAt` is not
available. Ownership is mutable and is not captured by the archive token model, so it is
explicitly not checked. Public RPCs/indexers and content gateways are trust dependencies;
the result is not a signed proof or provider consensus.

From code, `archiveWallets()`, `archiveProject()`, and `archiveToken()` make the same
archives and resolve with the manifest. They reject when nothing could be saved, so check
`manifest.incomplete` before treating a result as whole. `verifyArchive(root)` returns the
same `incomplete` record.

Programmatic callers use `verifyArchiveOnchain(root, { client?, gateways? })` and receive the same
structured statuses and per-field checks. Inject a configured Whitehash client to choose
infrastructure or to run deterministic local tests.

The older `index <project>` and implicit-address forms remain accepted for compatibility.

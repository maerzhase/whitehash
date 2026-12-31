---
"@whitehash/chain-reader": patch
"@whitehash/archive": patch
"@whitehash/react": patch
---

Read Ethereum and Base wallets from Node with the default settings. Public indexers and historical log queries refuse most clients outside a browser, so these lookups failed. They now fall back to current contract state, which every keyless RPC serves.

Include open form projects on Base, such as SPACE WANDERER, in wallet lookups. Open form tokens whose metadata is offline are rebuilt from their contract and the project metadata on IPFS.

`evm.ownershipSource: "rpc"` now reads contract state instead of scanning `Transfer` logs, and `evm.logChunkSize` no longer affects it. Set `evm.maxBlock` to keep the log scan. Collections in `evm.snapshot` are now added to the ones the factories list, instead of replacing the bundled list. The RPC must accept `eth_call` without a recipient address.

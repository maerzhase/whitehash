---
"@whitehash/core": patch
"@whitehash/chain-reader": patch
"@whitehash/onchfs-sw": patch
---

Replace default RPCs that stopped responding. Ethereum now uses `ethereum-rpc.publicnode.com` and `mainnet.gateway.tenderly.co`, and Sepolia uses `ethereum-sepolia-rpc.publicnode.com` and `sepolia.gateway.tenderly.co`. Apps that restrict outgoing requests, for example with a `connect-src` policy, need to allow the new hosts.

Ship populated Ethereum and Base collection snapshots. They were empty before, so a JSON-RPC wallet scan had to rediscover every collection first.

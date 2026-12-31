/**
 * Extend the committed EVM collection snapshots with `ProjectCreated` events
 * up to the current head.
 *
 * Usage:
 *   pnpm --filter @whitehash/chain-reader snapshot:update            # all EVM nets
 *   pnpm --filter @whitehash/chain-reader snapshot:update eip155:8453
 *
 * Needs built workspace dependencies (`pnpm build`). A weekly run takes seconds.
 * Rebuilding an emptied snapshot scans the full history: up to about 25 minutes.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { EVM_NETWORKS } from "../src/networks.js"
import type { EvmSnapshot } from "../src/types.js"
import { describeError, type EvmChain, HISTORY_RPCS, refreshSnapshot } from "./snapshot.js"

const arg = process.argv[2]
if (arg && !(arg in EVM_NETWORKS)) {
  console.error(`Unknown EVM chain: ${arg}`)
  process.exit(1)
}
const chains = (arg ? [arg] : Object.keys(EVM_NETWORKS)) as EvmChain[]

// One failing network must not discard the others, but it must fail the command.
for (const chain of chains) {
  const file = new URL(`../snapshots/${chain.replace(":", "-")}.json`, import.meta.url)
  const previous = JSON.parse(readFileSync(file, "utf8")) as EvmSnapshot
  const started = Date.now()
  let reported = 0
  try {
    const snapshot = await refreshSnapshot(chain, previous, (done, total) => {
      const percent = Math.floor((done / total) * 10) * 10
      if (percent > reported) {
        reported = percent
        console.log(`  ${chain}: ${percent}% of ${total} ranges`)
      }
    })
    const seconds = ((Date.now() - started) / 1_000).toFixed(1)
    if (snapshot) {
      writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`)
      const added = snapshot.collections.length - previous.collections.length
      console.log(
        `${chain}: ${snapshot.collections.length} collections (+${added}), scanned to block ${snapshot.lastScannedBlock} in ${seconds}s`,
      )
    } else {
      console.log(`${chain}: no new collections (${seconds}s)`)
    }
  } catch (error) {
    process.exitCode = 1
    console.error(`${chain} via ${HISTORY_RPCS[chain].url}: ${describeError(error)}`)
  }
}

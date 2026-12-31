/**
 * Check every default public provider and a few real tokens.
 *
 * Usage:
 *   pnpm --filter @whitehash/chain-reader providers:check
 *   pnpm --filter @whitehash/chain-reader providers:check --recheck-after 300 --output <dir>
 *
 * Needs built workspace dependencies (`pnpm build`). Exits 1 when something is
 * still failing after the recheck. `--output` writes `report.md` and `key.txt`,
 * where the key changes only when the set of failing checks changes.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { EVM_NETWORKS } from "../src/networks.js"
import type { EvmSnapshot } from "../src/types.js"
import { createProbes, failureKey, renderReport, runProbe } from "./provider-health.js"
import type { EvmChain } from "./snapshot.js"

const RETRY_DELAYS_MS = [2_000, 8_000]

const { values } = parseArgs({
  // pnpm forwards the separator when it is used.
  args: process.argv.slice(2).filter(arg => arg !== "--"),
  options: { "recheck-after": { type: "string" }, output: { type: "string" } },
})
const recheckSeconds = Number(values["recheck-after"] ?? 0)
if (!Number.isFinite(recheckSeconds) || recheckSeconds < 0) {
  throw new Error("--recheck-after expects a number of seconds")
}

const snapshots = Object.fromEntries(
  Object.keys(EVM_NETWORKS).map(chain => {
    const file = new URL(`../snapshots/${chain.replace(":", "-")}.json`, import.meta.url)
    return [chain, JSON.parse(readFileSync(file, "utf8")) as EvmSnapshot]
  }),
) as Record<EvmChain, EvmSnapshot>

const probes = createProbes(snapshots)
let results = await Promise.all(probes.map(probe => runProbe(probe, RETRY_DELAYS_MS)))

if (recheckSeconds > 0 && failureKey(results)) {
  console.log(`Something failed; checking it again in ${recheckSeconds}s.`)
  await new Promise(resolve => setTimeout(resolve, recheckSeconds * 1_000))
  results = await Promise.all(
    results.map((result, index) =>
      result.status === "failed" ? runProbe(probes[index]!, RETRY_DELAYS_MS) : result,
    ),
  )
}

const report = renderReport(results)
for (const { status, subject, role, detail } of results) {
  console.log(`${status.padEnd(7)} ${subject} (${role})${detail ? `: ${detail}` : ""}`)
}
if (values.output) {
  mkdirSync(values.output, { recursive: true })
  writeFileSync(join(values.output, "report.md"), report)
  writeFileSync(join(values.output, "key.txt"), failureKey(results))
}
// Open sockets of timed-out requests must not keep the process alive.
process.exit(failureKey(results) ? 1 : 0)

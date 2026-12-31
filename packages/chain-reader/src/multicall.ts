/** A result of viem's `multicall` with `allowFailure`. */
export interface MulticallResult {
  status: "success" | "failure"
  result?: unknown
  error?: Error
}

/**
 * Throw when a multicall request itself failed. viem reports that as a failure
 * of every call in it, which unlike a contract revert says nothing about the
 * contracts. Pass the results of one request.
 */
export function throwIfNotAnswered(results: readonly MulticallResult[]): void {
  if (results.length === 0 || results.some(result => result.status === "success")) return
  const { error } = results[0]!
  if (error && !/revert|returned no data/i.test(error.message)) throw error
}

import { parseRef, type ChainId, type ProjectRef } from "@whitehash/chain-reader"

/** Read a serialized project ref, or combine a bare project ID with its chain. */
export function readProjectRef(project: string, chain?: ChainId): ProjectRef {
  if (!/^(?:whitehash:\/\/)?\/?project\//.test(project)) {
    if (!chain) {
      throw new Error("A chain is required when the project ID is not a serialized ref")
    }
    return { type: "project", chain, id: project }
  }
  const ref = parseRef(project, "project")
  if (chain && ref.chain !== chain) {
    throw new Error(`Project ref uses ${ref.chain}, but --chain selected ${chain}`)
  }
  return ref
}

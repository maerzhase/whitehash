/** What is missing from an archive, and how to say so. */

/**
 * - `unavailable`: no artwork to save was found, such as lost generator code.
 * - `refused`: the files were read, but cannot be archived safely or completely.
 * - `failed`: something could not be read this time.
 */
export type SkipKind = "unavailable" | "refused" | "failed"

export interface SkippedToken {
  chain: string
  contract: string
  tokenId: string
  name: string | null
  kind: SkipKind
  reason: string
}

/** Recorded in a manifest when the archive lacks something that belongs in it. */
export interface ArchiveGaps {
  skipped: SkippedToken[]
  /** Anything else that is missing, such as a chain that could not be read. */
  warnings: string[]
  /** Set when `--limit` left artworks out on purpose. */
  limited?: { requested: number; found: number }
}

export class ArchiveError extends Error {
  constructor(
    message: string,
    readonly kind: SkipKind,
    /** A short reason that reads the same for every token it applies to. */
    readonly reason: string = message,
  ) {
    super(message)
  }
}

/** Names and messages can come from artwork, so keep them from driving the terminal. */
export function plainText(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
}

/** The same for output that spans lines and is not to be shortened. */
export function safeText(value: string): string {
  return value.replace(/[^\P{C}\n\t]+/gu, " ")
}

export function tokenLabel(token: {
  contract: string
  tokenId: string
  name: string | null
}): string {
  return plainText(token.name ?? `${token.contract} #${token.tokenId}`)
}

const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? "" : "s"}`

const NAMES_SHOWN = 5

/** Group the gaps by reason, most frequent first. */
export function describeGaps(gaps: ArchiveGaps): string[] {
  const lines: string[] = []
  const groups = new Map<string, SkippedToken[]>()
  for (const token of gaps.skipped) {
    groups.set(token.reason, [...(groups.get(token.reason) ?? []), token])
  }
  for (const [reason, tokens] of [...groups].sort(([, a], [, b]) => b.length - a.length)) {
    const names = tokens.slice(0, NAMES_SHOWN).map(tokenLabel).join(", ")
    const more = tokens.length > NAMES_SHOWN ? `, and ${tokens.length - NAMES_SHOWN} more` : ""
    lines.push(`  ${count(tokens.length, "artwork")}: ${plainText(reason)}`, `    ${names}${more}`)
  }
  for (const warning of gaps.warnings) lines.push(`  ${plainText(warning)}`)
  if (gaps.limited) {
    lines.push(`  Only ${gaps.limited.requested} of ${gaps.limited.found} artworks were requested.`)
  }
  return lines
}

/** Whether something is missing that the person did not leave out on purpose. */
export function hasUnexpectedGaps(gaps: ArchiveGaps | undefined): gaps is ArchiveGaps {
  return gaps !== undefined && (gaps.skipped.length > 0 || gaps.warnings.length > 0)
}

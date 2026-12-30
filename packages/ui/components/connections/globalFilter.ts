import type { Connection } from '~/types'

// Fields the connections search box matches against. This mirrors the columns
// shown in the table so a search finds whatever the user can actually see.
//
// The destination IP / remote destination were dropped when the manual filter
// replaced the old fuzzy column filter during the Nuxt migration, which broke
// searching connections by IP address (#2013). They are restored here.
//
// The inbound IP is left out on purpose: it is the proxy's own address, so many
// unrelated connections can share it.
export function connectionMatchesGlobalFilter(
  conn: Connection,
  filter: string,
): boolean {
  const needle = filter.trim().toLowerCase()
  if (!needle) return true

  const haystack = [
    conn.metadata.host,
    conn.metadata.sniffHost,
    conn.metadata.destinationIP,
    conn.metadata.remoteDestination,
    conn.metadata.sourceIP,
    conn.metadata.process,
    conn.metadata.inboundUser,
    // Same text as the rule column, so "RuleSet : google" matches too.
    conn.rulePayload ? `${conn.rule} : ${conn.rulePayload}` : conn.rule,
    ...conn.chains,
  ]

  return haystack.some((value) => value?.toLowerCase().includes(needle))
}

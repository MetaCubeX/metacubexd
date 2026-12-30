// The close button acts on the listed connections when the user picked them
// with a search or a source IP. Otherwise a single request closes everything.
export function shouldCloseListedOnly(
  globalFilter: string,
  sourceIPFilter: string,
): boolean {
  return Boolean(globalFilter || sourceIPFilter)
}

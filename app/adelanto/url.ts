export type SearchParams = Record<string, string | string[] | undefined>

/** `/adelanto` with every query parameter of the original URL (utm, devStep, …), repeated ones included. */
export function adelantoUrl(searchParams: SearchParams): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(searchParams)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, v)
  }
  const qs = query.toString()
  return qs ? `/adelanto?${qs}` : "/adelanto"
}

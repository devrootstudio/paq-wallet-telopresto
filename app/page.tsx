import { redirect } from "next/navigation"
import { adelantoUrl, type SearchParams } from "@/app/adelanto/url"

/**
 * `/` keeps working for the links and campaigns already out there: it sends to `/adelanto`, the
 * original product, with the same query string. `/telopresto` is only reached by its own link.
 */
export default async function Root({ searchParams }: { searchParams: Promise<SearchParams> }) {
  redirect(adelantoUrl(await searchParams))
}

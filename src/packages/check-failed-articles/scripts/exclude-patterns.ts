/**
 * URLs matching any of these regexes are operator-driven excludes — the canary
 * will not list them even when their crawl/summary axis is in a terminal
 * unsuccessful state. Add an entry only for a class of URL the operator has
 * already decided is "known broken / not worth investigating again" (e.g., a
 * site that requires authentication, a content type the product doesn't
 * support, a stale customer asset that will never resolve).
 *
 * Each entry is matched against the row's `originalUrl` (or `url` for legacy
 * rows without `originalUrl`). The match is a regex test, so a single entry
 * can cover a whole domain or path prefix.
 *
 * Adding a real, fixable failure URL here silently hides the regression — be
 * intentional, and prefer fixing the underlying crawler/summary path first.
 */
export const EXCLUDE_PATTERNS: readonly RegExp[] = [
	// castorama.fr product listing for a Keter garden storage box — an
	// e-commerce product page, not the readable article content the product
	// renders, so the crawl exhausts retries with nothing worth re-saving behind
	// it. The stored
	// row's dimension segment is `…270-l-l-118-x-h-57…` (L 118 cm); `1?18`
	// tolerates the one-digit transcription variant so the exclude holds whether
	// the row reads `l-l-118` or `l-l-18`.
	/^https:\/\/www\.castorama\.fr\/coffre-de-jardin-resine-effet-rotin-tresse-270-l-l-1?18-x-h-57-x-p-45-cm-marron-keter-emily\/7290112634603_CAFR\.prd$/i,
	// (n) X/Twitter profile pages are not articles: oEmbed answers a profile
	// URL with a 404 or an empty "Posts by <handle>" timeline stub, never
	// readable content. Tweet permalinks must still surface.
	/^https?:\/\/(?:(?:www|mobile)\.)?(?:twitter|x)\.com\/[a-z0-9_]{1,15}\/?(?:[?#]|$)/i,
	/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:economist\.com|wsj\.com|nytimes\.com|ft\.com|derekthompson\.org|newcomer\.co|tomshardware\.com|nationalreview\.com)(?:[/:?#]|$)/i,
	/^(?:https?:\/\/)?music\.amazon\.(?:ae|ca|co\.jp|co\.uk|com|com\.au|com\.be|com\.br|com\.mx|com\.tr|de|eg|es|fr|ie|in|it|nl|pl|sa|se|sg)(?:[/:?#]|$)/i,
	/^https:\/\/substack\.com\/inbox\?redirect_url=https%3A%2F%2Fnewsletter\.pragmaticengineer\.com%2Fp%2Fbuilding-resilient-systems-with-sam%2Fcomments%3Futm_source%3Dsubstack%252Csubstack%26publication_id%3D458709%26post_id%3D218980052%26utm_medium%3Demail%252Cemail%26isFreemail%3Dfalse%26comments%3Dtrue%26utm_campaign%3Demail-half-magic-comments%26action%3Dpost-comment%26r%3D[^&#]*$/i,
	/^https:\/\/news\.ycombinator\.com\/item\?id$/i,
];

export function isExcluded(url: string, patterns: readonly RegExp[]): boolean {
	for (const pattern of patterns) {
		if (pattern.test(url)) return true;
	}
	return false;
}

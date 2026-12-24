import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { parseHttpUrl } from "../inbox/parse-http-url";

export type WrapperFamily = "newsletter-tracker" | "apple-news" | "archive-snapshot" | "archive-outbound" | "share-intent";

export type UnwrappedUrl = { url: string; contentSourceUrl?: string };

const WAYBACK_ORIGIN = "https://web.archive.org";
const WAYBACK_HOSTS: ReadonlySet<string> = new Set(["web.archive.org", "wayback.archive.org", "www.web.archive.org"]);
const ARCHIVE_TODAY_HOSTS: ReadonlySet<string> = new Set([
	"archive.ph",
	"archive.is",
	"archive.today",
	"archive.md",
	"archive.li",
	"archive.fo",
	"archive.vn",
]);
const ARCHIVE_HOSTS: ReadonlySet<string> = new Set([...WAYBACK_HOSTS, ...ARCHIVE_TODAY_HOSTS]);
const ARCHIVE_TODAY_RESERVED_SEGMENTS: ReadonlySet<string> = new Set(["newest", "oldest", "wip", "o", "timemap", "timegate"]);
const APPLE_NEWS_HOSTS: ReadonlySet<string> = new Set(["apple.news", "www.apple.news"]);
const TWEET_INTENT_HOSTS: ReadonlySet<string> = new Set(["twitter.com", "www.twitter.com", "x.com", "www.x.com"]);
const LINKEDIN_SHARE_HOSTS: ReadonlySet<string> = new Set(["linkedin.com", "www.linkedin.com"]);
const REDDIT_MEDIA_VIEWER_HOSTS: ReadonlySet<string> = new Set(["reddit.com", "www.reddit.com"]);
const REDDIT_IMAGE_HOST = "i.redd.it";
const SPRINGER_LINK_ORIGIN = "https://link.springer.com";
const SPRINGER_LINK_HOST = "link.springer.com";
const SUBSTACK_HOSTS: ReadonlySet<string> = new Set(["substack.com", "open.substack.com"]);

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BONOBO_LINK_PATH = new RegExp(`^/links/\\d+/${UUID}(?:/|$)`, "i");
const COOPERPRESS_LINK_PATH = /^\/link\/\d+\/[^/]+$/;
const MAILCHIMP_HOST = /^us\d*\.list-manage\.com$/;
const MAILCHIMP_CLICK_PATH = /^\/track\/click$/;
const WEEKLYFILET_LINK_PATH = /^\/r\/[0-9a-f]+$/i;
const SUBSTACK_SHARE_PATH = /^\/pub\/[^/]+\/p\/[^/]+$/;
const SUBSTACK_APP_LINK_PATH = /^\/app-link\/post$/;
const SUBSTACK_REDIRECT_PATH = /^\/redirect\/[^/]+$/;
const SUBSTACK_VERSIONED_REDIRECT_PATH = /^\/redirect\/2\/[^/]+$/;
const PRAGMATIC_ENGINEER_POST_PATH = /^\/p\/[^/]+\/?$/;
const OPAQUE_TOKEN_PATH = /^\/[A-Za-z0-9_-]+$/;
const GOOGLE_SHARE_HOP_PATH = /^\/share\.google$/;
const TWEET_INTENT_PATH = /^\/intent\/(?:tweet|post)$/;
const LINKEDIN_SHARE_ARTICLE_PATH = /^\/shareArticle$/;
const REDDIT_MEDIA_VIEWER_PATH = /^\/media$/;
const SPRINGER_PDF_VIEWER_PATH = /^\/epdf\/(10\.\d+\/[^/].*)$/;
const SEMAFOR_SHORT_LINK_PATH = /^\/s\/[A-Za-z0-9]+$/;
const BEEHIIV_LINK_PATH = /^\/ss\/c\/.+/;
const HUBSPOT_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.hubspotlinks\.com$/;
const HUBSPOT_CLICK_PATH = /^\/Ctc\/.+/;
const HUBSPOT_TRACK_PATH = /^\/events\/public\/v1\/encoded\/track\/tc\/.+/;
const QUORA_CLICK_PATH = /^\/qemail\/track_click$/;

const WAYBACK_STAMPED_PATH = /^\/web\/([^/]+)\/(.+)$/;
const WAYBACK_UNSTAMPED_PATH = /^\/(?:web|save)\/(.+)$/;
const WAYBACK_CAPTURE_TIMESTAMP = /^\d{1,14}(?:(?:id|if|fr)_)?$/;
const WAYBACK_ASSET_TIMESTAMP = /^\d{1,14}[a-z]{2}_$/;
const WAYBACK_CALENDAR_TIMESTAMP = /^\d*(?:\*|%2a)$/i;

const ARCHIVE_TODAY_SCREENSHOT = /^\/([A-Za-z0-9]+)\/[0-9a-f]+\/scr\.png$/;
const ARCHIVE_TODAY_WIP = /^\/wip\/([A-Za-z0-9]+)$/;
const ARCHIVE_TODAY_OUTBOUND = /^\/o\/([A-Za-z0-9]+)\/(.+)$/;
const ARCHIVE_TODAY_SELECTOR = /^\/(?:newest|oldest)\/(.+)$/;
const ARCHIVE_TODAY_SNAPSHOT = /^\/(?:\d{14}|\d{4}\.\d{2}(?:\.\d{2}(?:-\d{1,6})?)?)\/(.+)$/;
const ARCHIVE_TODAY_PARTIAL_TIMESTAMP = /^\/\d{1,13}\/(.+)$/;
const ARCHIVE_TODAY_LISTING = /^\/(.+)$/;

const COLLAPSED_SCHEME = /^(https?:)\/(?!\/)/i;
const ENCODED_SCHEME = /^https?%3a/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const PREFIX_WILDCARD = /(?:\*|%2a)$/i;

const SUBSTACK_COMMENT_VIEW_PARAMS: readonly string[] = ["action", "comments"];
const SUBSTACK_REDIRECT_PARAMS: readonly string[] = ["r", "publication_id", "post_id", "isFreemail", "triedRedirect"];

type TrackerRule = {
	host: string | RegExp;
	path: RegExp;
	requiresParam?: string;
	newSavesOnly?: true;
	unlockOnChallenge?: true;
};

const SUBSTACK_APP_LINK: TrackerRule = { host: "substack.com", path: SUBSTACK_APP_LINK_PATH };
const SUBSTACK_VERSIONED_REDIRECT: TrackerRule = {
	host: "substack.com",
	path: SUBSTACK_VERSIONED_REDIRECT_PATH,
	newSavesOnly: true,
};

const NEWSLETTER_TRACKERS: readonly TrackerRule[] = [
	{ host: "leadershipintech.com", path: BONOBO_LINK_PATH },
	{ host: "csharpdigest.net", path: BONOBO_LINK_PATH },
	{ host: "javascriptweekly.com", path: COOPERPRESS_LINK_PATH },
	{ host: MAILCHIMP_HOST, path: MAILCHIMP_CLICK_PATH },
	{ host: MAILCHIMP_HOST, path: OPAQUE_TOKEN_PATH, requiresParam: "c2id" },
	{ host: "newsletter.weeklyfilet.com", path: WEEKLYFILET_LINK_PATH },
	{ host: "open.substack.com", path: SUBSTACK_SHARE_PATH },
	SUBSTACK_APP_LINK,
	{ host: "substack.com", path: SUBSTACK_REDIRECT_PATH },
	SUBSTACK_VERSIONED_REDIRECT,
	{ host: "share.google", path: OPAQUE_TOKEN_PATH },
	{ host: "www.google.com", path: GOOGLE_SHARE_HOP_PATH, requiresParam: "q" },
	{ host: "semafor.com", path: SEMAFOR_SHORT_LINK_PATH },
	{ host: "link.mail.beehiiv.com", path: BEEHIIV_LINK_PATH, newSavesOnly: true, unlockOnChallenge: true },
	{ host: "elinkc09.newsletter.manager.dev", path: BEEHIIV_LINK_PATH, newSavesOnly: true, unlockOnChallenge: true },
	{ host: HUBSPOT_HOST, path: HUBSPOT_CLICK_PATH, newSavesOnly: true },
	{ host: HUBSPOT_HOST, path: HUBSPOT_TRACK_PATH, newSavesOnly: true },
	{ host: "www.quora.com", path: QUORA_CLICK_PATH, newSavesOnly: true },
];

function hostnameOf(parsed: URL): string {
	return parsed.hostname.endsWith(".") ? parsed.hostname.slice(0, -1) : parsed.hostname;
}

function pathWithQuery(parsed: URL): string {
	return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function matchesTracker(rule: TrackerRule, host: string, parsed: URL): boolean {
	const hostMatches = typeof rule.host === "string" ? rule.host === host : rule.host.test(host);
	if (!hostMatches || !rule.path.test(parsed.pathname)) return false;
	return rule.requiresParam === undefined || parsed.searchParams.has(rule.requiresParam);
}

function decodeEncodedScheme(raw: string): string | undefined {
	if (!ENCODED_SCHEME.test(raw)) return raw;
	try {
		return decodeURIComponent(raw);
	} catch {
		return undefined;
	}
}

function withAssumedScheme(raw: string): string {
	if (HAS_SCHEME.test(raw)) return raw;
	const [firstSegment] = raw.split(/[/?#]/);
	return firstSegment.includes(".") ? `https://${raw}` : raw;
}

function normaliseInnerUrl(raw: string): string | undefined {
	if (PREFIX_WILDCARD.test(raw)) return undefined;
	const decoded = decodeEncodedScheme(raw);
	if (decoded === undefined) return undefined;
	return parseHttpUrl(withAssumedScheme(decoded.replace(COLLAPSED_SCHEME, "$1//")))?.href;
}

function captureOf(params: { rawInner: string; contentSourceUrl: string }): UnwrappedUrl | undefined {
	const inner = normaliseInnerUrl(params.rawInner);
	return inner === undefined ? undefined : { url: inner, contentSourceUrl: params.contentSourceUrl };
}

function waybackLatestCaptureOf(rawInner: string): UnwrappedUrl | undefined {
	const inner = normaliseInnerUrl(rawInner);
	return inner === undefined ? undefined : { url: inner, contentSourceUrl: `${WAYBACK_ORIGIN}/web/${inner}` };
}

function waybackCapturedInnerOf(path: string): string | undefined {
	const stamped = WAYBACK_STAMPED_PATH.exec(path);
	return stamped !== null && WAYBACK_CAPTURE_TIMESTAMP.test(stamped[1]) ? stamped[2] : undefined;
}

function unwrapWayback(parsed: URL): UnwrappedUrl | undefined {
	const path = pathWithQuery(parsed);
	const capturedInner = waybackCapturedInnerOf(path);
	if (capturedInner !== undefined) return captureOf({ rawInner: capturedInner, contentSourceUrl: `${WAYBACK_ORIGIN}${path}` });
	const stamped = WAYBACK_STAMPED_PATH.exec(path);
	if (stamped !== null) {
		const [, timestamp, rawInner] = stamped;
		if (WAYBACK_ASSET_TIMESTAMP.test(timestamp)) return undefined;
		if (WAYBACK_CALENDAR_TIMESTAMP.test(timestamp)) return waybackLatestCaptureOf(rawInner);
	}
	const unstamped = WAYBACK_UNSTAMPED_PATH.exec(path);
	return unstamped === null ? undefined : waybackLatestCaptureOf(unstamped[1]);
}

function archiveTodayNewestOf(params: { origin: string; rawInner: string }): UnwrappedUrl | undefined {
	const inner = normaliseInnerUrl(params.rawInner);
	return inner === undefined ? undefined : { url: inner, contentSourceUrl: `${params.origin}/newest/${inner}` };
}

function unwrapArchiveToday(parsed: URL): UnwrappedUrl | undefined {
	const { origin, pathname } = parsed;
	const path = pathWithQuery(parsed);
	const collapsed = ARCHIVE_TODAY_SCREENSHOT.exec(pathname) ?? ARCHIVE_TODAY_WIP.exec(pathname);
	if (collapsed !== null) return { url: `${origin}/${collapsed[1]}` };
	const exact = ARCHIVE_TODAY_SELECTOR.exec(path) ?? ARCHIVE_TODAY_SNAPSHOT.exec(path);
	if (exact !== null) return captureOf({ rawInner: exact[1], contentSourceUrl: parsed.href });
	const listing = ARCHIVE_TODAY_PARTIAL_TIMESTAMP.exec(path) ?? ARCHIVE_TODAY_LISTING.exec(path);
	return listing === null ? undefined : archiveTodayNewestOf({ origin, rawInner: listing[1] });
}

function unwrapArchive(parsed: URL): UnwrappedUrl | undefined {
	const host = hostnameOf(parsed);
	if (WAYBACK_HOSTS.has(host)) return unwrapWayback(parsed);
	if (ARCHIVE_TODAY_HOSTS.has(host)) return unwrapArchiveToday(parsed);
	return undefined;
}

function isArchiveTodayShortId(parsed: URL): boolean {
	return (
		ARCHIVE_TODAY_HOSTS.has(hostnameOf(parsed)) &&
		OPAQUE_TOKEN_PATH.test(parsed.pathname) &&
		!ARCHIVE_TODAY_RESERVED_SEGMENTS.has(parsed.pathname.slice(1))
	);
}

function archiveTodayOutbound(parsed: URL): RegExpExecArray | null {
	return ARCHIVE_TODAY_HOSTS.has(hostnameOf(parsed)) ? ARCHIVE_TODAY_OUTBOUND.exec(pathWithQuery(parsed)) : null;
}

function isTweetIntent(parsed: URL): boolean {
	return TWEET_INTENT_HOSTS.has(hostnameOf(parsed)) && TWEET_INTENT_PATH.test(parsed.pathname);
}

function linkedInSharedArticleOf(parsed: URL): URL | undefined {
	if (!LINKEDIN_SHARE_HOSTS.has(hostnameOf(parsed)) || !LINKEDIN_SHARE_ARTICLE_PATH.test(parsed.pathname)) return undefined;
	const shared = parsed.searchParams.get("url");
	return shared === null ? undefined : parseHttpUrl(shared);
}

function redditViewedImageOf(parsed: URL): URL | undefined {
	if (!REDDIT_MEDIA_VIEWER_HOSTS.has(hostnameOf(parsed)) || !REDDIT_MEDIA_VIEWER_PATH.test(parsed.pathname)) return undefined;
	const viewed = parsed.searchParams.get("url");
	const image = viewed === null ? undefined : parseHttpUrl(viewed);
	return image !== undefined && hostnameOf(image) === REDDIT_IMAGE_HOST ? image : undefined;
}

function springerViewedArticleOf(parsed: URL): URL | undefined {
	if (hostnameOf(parsed) !== SPRINGER_LINK_HOST) return undefined;
	const viewed = SPRINGER_PDF_VIEWER_PATH.exec(parsed.pathname);
	return viewed === null ? undefined : new URL(`/article/${viewed[1]}`, SPRINGER_LINK_ORIGIN);
}

const MAX_USER_ARTICLE_KEY_BYTES = 1024;

function outgrowsUserArticleKey(url: string): boolean {
	return new TextEncoder().encode(ArticleResourceUniqueId.parse(url).value).length > MAX_USER_ARTICLE_KEY_BYTES;
}

function trackerRuleOf(url: string): TrackerRule | undefined {
	const parsed = parseHttpUrl(url);
	if (parsed === undefined) return undefined;
	const host = hostnameOf(parsed);
	return NEWSLETTER_TRACKERS.find((rule) => matchesTracker(rule, host, parsed));
}

function shapeFamilyOf(parsed: URL): WrapperFamily | undefined {
	const host = hostnameOf(parsed);
	if (archiveTodayOutbound(parsed) !== null) return "archive-outbound";
	if (
		isTweetIntent(parsed) ||
		linkedInSharedArticleOf(parsed) !== undefined ||
		redditViewedImageOf(parsed) !== undefined ||
		springerViewedArticleOf(parsed) !== undefined
	)
		return "share-intent";
	if (NEWSLETTER_TRACKERS.some((rule) => matchesTracker(rule, host, parsed))) return "newsletter-tracker";
	if (APPLE_NEWS_HOSTS.has(host) && OPAQUE_TOKEN_PATH.test(parsed.pathname)) return "apple-news";
	if (unwrapArchive(parsed) !== undefined || isArchiveTodayShortId(parsed)) return "archive-snapshot";
	return undefined;
}

export function wrapperFamilyOf(url: string): WrapperFamily | undefined {
	const parsed = parseHttpUrl(url);
	if (parsed === undefined) return undefined;
	return shapeFamilyOf(parsed) ?? (outgrowsUserArticleKey(url) ? "newsletter-tracker" : undefined);
}

export function isArchiveHost(url: string): boolean {
	const parsed = parseHttpUrl(url);
	return parsed !== undefined && ARCHIVE_HOSTS.has(hostnameOf(parsed));
}

export function hasWrapperShape(url: string): boolean {
	const parsed = parseHttpUrl(url);
	return parsed !== undefined && (ARCHIVE_HOSTS.has(hostnameOf(parsed)) || shapeFamilyOf(parsed) !== undefined);
}

export function pageHostUrl(page: { savedUrl: string; documentUrl: string }): URL {
	return new URL(hasWrapperShape(page.documentUrl) ? page.savedUrl : page.documentUrl);
}

export function isWrapperUrl(url: string): boolean {
	return isArchiveHost(url) || wrapperFamilyOf(url) !== undefined;
}

export function isStoredWrapperUrl(url: string): boolean {
	if (!isWrapperUrl(url)) return false;
	return trackerRuleOf(url)?.newSavesOnly !== true || outgrowsUserArticleKey(url);
}

export function isUnlockableTrackerUrl(url: string): boolean {
	return trackerRuleOf(url)?.unlockOnChallenge === true;
}

export function isSubstackVersionedRedirect(url: string): boolean {
	return trackerRuleOf(url) === SUBSTACK_VERSIONED_REDIRECT;
}

function unwrapTweetIntent(url: string, parsed: URL): UnwrappedUrl {
	const shared = parsed.searchParams.get("url");
	if (shared === null) return { url };
	const original = parseHttpUrl(shared);
	if (original === undefined) return { url };
	return { url: original.href };
}

export function unwrapWrapperUrl(url: string): UnwrappedUrl {
	const parsed = parseHttpUrl(url);
	if (parsed === undefined) return { url };
	const outbound = archiveTodayOutbound(parsed);
	if (outbound !== null) return { url: normaliseInnerUrl(outbound[2]) ?? url };
	const archived = unwrapArchive(parsed);
	if (archived !== undefined) return archived;
	if (isTweetIntent(parsed)) return unwrapTweetIntent(url, parsed);
	const linkedInShared = linkedInSharedArticleOf(parsed);
	if (linkedInShared !== undefined) return { url: linkedInShared.href };
	const redditViewedImage = redditViewedImageOf(parsed);
	if (redditViewedImage !== undefined) return { url: redditViewedImage.href };
	const springerViewedArticle = springerViewedArticleOf(parsed);
	if (springerViewedArticle !== undefined) return { url: springerViewedArticle.href };
	return { url };
}

export function waybackCaptureOriginalOf(url: string): string | undefined {
	const parsed = parseHttpUrl(url);
	if (parsed === undefined || !WAYBACK_HOSTS.has(hostnameOf(parsed))) return undefined;
	const capturedInner = waybackCapturedInnerOf(pathWithQuery(parsed));
	return capturedInner === undefined ? undefined : normaliseInnerUrl(capturedInner);
}

export function stripRedirectAddedParams(params: { wrapperUrl: string; targetUrl: string }): string {
	const wrapper = parseHttpUrl(params.wrapperUrl);
	if (wrapper === undefined || !SUBSTACK_HOSTS.has(hostnameOf(wrapper))) return params.targetUrl;
	const target = parseHttpUrl(params.targetUrl);
	if (target === undefined) return params.targetUrl;
	if (matchesTracker(SUBSTACK_VERSIONED_REDIRECT, hostnameOf(wrapper), wrapper)) {
		if (hostnameOf(target) !== "newsletter.pragmaticengineer.com" || !PRAGMATIC_ENGINEER_POST_PATH.test(target.pathname)) {
			return params.targetUrl;
		}
		target.searchParams.delete("r");
		return target.href;
	}
	for (const name of SUBSTACK_REDIRECT_PARAMS) target.searchParams.delete(name);
	if (matchesTracker(SUBSTACK_APP_LINK, hostnameOf(wrapper), wrapper)) {
		for (const name of SUBSTACK_COMMENT_VIEW_PARAMS) target.searchParams.delete(name);
	}
	return target.href;
}

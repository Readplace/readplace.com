import { parseHttpUrl } from "./parse-http-url";

type ProfileRule = {
	hosts: ReadonlySet<string>;
	path: RegExp;
	reserved: ReadonlySet<string>;
	requiresParam?: string;
};

const NO_RESERVED_NAMES: ReadonlySet<string> = new Set();
const FACEBOOK_HOSTS: ReadonlySet<string> = new Set(["facebook.com"]);
const FACEBOOK_FEATURES: ReadonlySet<string> = new Set([
	"ads",
	"business",
	"events",
	"gaming",
	"groups",
	"hashtag",
	"help",
	"live",
	"login",
	"marketplace",
	"media",
	"notes",
	"photo",
	"photos",
	"policies",
	"posts",
	"privacy",
	"reel",
	"reels",
	"search",
	"settings",
	"share",
	"sharer",
	"stories",
	"video",
	"videos",
	"watch",
]);
const INSTAGRAM_FEATURES: ReadonlySet<string> = new Set([
	"about",
	"accounts",
	"direct",
	"explore",
	"legal",
	"p",
	"reel",
	"reels",
	"stories",
	"tv",
]);
const TWITTER_FEATURES: ReadonlySet<string> = new Set([
	"about",
	"compose",
	"explore",
	"hashtag",
	"home",
	"i",
	"intent",
	"jobs",
	"login",
	"messages",
	"notifications",
	"privacy",
	"search",
	"settings",
	"share",
	"signup",
	"tos",
]);

const PROFILE_RULES: readonly ProfileRule[] = [
	{ hosts: FACEBOOK_HOSTS, path: /^\/([a-z0-9.-]+)\/?$/i, reserved: FACEBOOK_FEATURES },
	{ hosts: FACEBOOK_HOSTS, path: /^\/profile\.php$/i, reserved: NO_RESERVED_NAMES, requiresParam: "id" },
	{ hosts: FACEBOOK_HOSTS, path: /^\/(?:people|pages)\/[^/]+\/\d+\/?$/i, reserved: NO_RESERVED_NAMES },
	{ hosts: FACEBOOK_HOSTS, path: /^\/p\/[^/]+\/?$/i, reserved: NO_RESERVED_NAMES },
	{ hosts: new Set(["instagram.com"]), path: /^\/([a-z0-9._]+)\/?$/i, reserved: INSTAGRAM_FEATURES },
	{ hosts: new Set(["tiktok.com"]), path: /^\/@[^/]+\/?$/, reserved: NO_RESERVED_NAMES },
	{ hosts: new Set(["twitter.com", "x.com"]), path: /^\/([a-z0-9_]{1,15})\/?$/i, reserved: TWITTER_FEATURES },
	{ hosts: new Set(["linkedin.com"]), path: /^\/(?:in|company|school|showcase)\/[^/]+\/?$/i, reserved: NO_RESERVED_NAMES },
	{ hosts: new Set(["youtube.com"]), path: /^\/(?:@[^/]+|(?:channel|c|user)\/[^/]+)\/?$/i, reserved: NO_RESERVED_NAMES },
	{ hosts: new Set(["threads.net", "threads.com"]), path: /^\/@[^/]+\/?$/, reserved: NO_RESERVED_NAMES },
];

const SCRIPT_PAGE = /\.php\/?$/i;
const INSTAGRAM_LOGIN_PATH = /^\/accounts\/login\/?$/;

function siteOf(url: URL): string {
	return url.hostname.replace(/\.$/, "").replace(/^(?:www|m)\./, "");
}

function matchesProfileRule(rule: ProfileRule, url: URL): boolean {
	if (!rule.hosts.has(siteOf(url))) return false;
	if (rule.requiresParam === undefined ? SCRIPT_PAGE.test(url.pathname) : !url.searchParams.has(rule.requiresParam)) return false;
	const match = rule.path.exec(url.pathname);
	if (match === null) return false;
	return !match.slice(1).some((name) => rule.reserved.has(name.toLowerCase()));
}

function behindInstagramLogin(url: URL): URL | undefined {
	if (siteOf(url) !== "instagram.com" || !INSTAGRAM_LOGIN_PATH.test(url.pathname)) return url;
	return parseHttpUrl(url.searchParams.get("next") ?? "");
}

export function isSocialProfileUrl(url: string): boolean {
	const parsed = parseHttpUrl(url);
	const page = parsed === undefined ? undefined : behindInstagramLogin(parsed);
	return page !== undefined && PROFILE_RULES.some((rule) => matchesProfileRule(rule, page));
}

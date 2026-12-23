import { validateSaveableUrl } from "@packages/domain/article";

type AccountCategory = "profile-address" | "account-page";

type AddressCategory =
	| "homepage"
	| "subscribe-or-sign-in-page"
	| "refused-address"
	| "signed-storage-link"
	| "private-conversation"
	| "substack-list"
	| AccountCategory;

const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;
const NEWSLETTER_ISSUE_ADDRESS = /^email:\/\//i;
const TRACKING_PARAMETER_NAME = /^(utm_[a-z]+|_bhlid|embedding_publication_id)$/;
const SUBSCRIBE_OR_SIGN_IN_SEGMENT = /(^|\/)(subscribe|login|signin|sign-in|signup|sign-up|register)(\/|$)/i;
const RETURN_PARAMETER_NAME = /^(return_?to|dest|redirect|next|ru)$/i;
const WEB_ADDRESS_VALUE = /^https?:\//i;
const SIGNED_STORAGE_LINKS: readonly RegExp[] = [
	/^[^#?]*(?=\?)(?=[^#]*[?&]AWSAccessKeyId=)(?=[^#]*[?&]Signature=)(?=[^#]*[?&]Expires=\d)/i,
	/^[^#?]*(?=\?)(?=[^#]*[?&]X-Amz-Signature=)(?=[^#]*[?&]X-Amz-Expires=\d)/i,
	/^[^#?]*(?=\?)(?=[^#]*[?&]Key-Pair-Id=)(?=[^#]*[?&]Signature=)(?=[^#]*[?&]Expires=\d)/i,
];
const PRIVATE_CONVERSATION = /^(chatgpt\.com\/c\/.|(t|telegram)\.me\/c\/\d)/;
const SUBSTACK_LIST = /^[a-z0-9-]+\.substack\.com\/[ts]\/[^/]+\/?$/;
const PROFILE_PATH = /^\/@[\w.]+\/?$/;
const ACCOUNT_SITE = /^(facebook\.com|instagram\.com|([a-z]{2}\.)?pinterest\.com)$/;
const ACCOUNT_NAME_PATH = /^\/(?=[^/]*[a-z])[^/]+\/?$/i;
const SERVER_FILE_PATH = /\.(php|html?|aspx?)\/?$/i;
const SITE_PAGE_PATH = /^\/(about|accounts|ads|business|careers|dialog|direct|discover|events|explore|flx|gaming|groups|hashtag|help|home|i|ideas|legal|live|login|marketplace|media|messages|notes|notifications|p|permalink|photo|photos|pin|plugins|policies|policy|posts|privacy|r|reel|reels|search|settings|share|sharer|shop|stories|story|tag|terms|today|topics|tv|video|videos|watch)\/?$/i;
const POST_PARAMETER_NAME = /^(story_fbid|fbid|v|id|next|u|url)$/;

function carriesAnotherPage(query: URLSearchParams): boolean {
	return [...query].some(
		([name, value]) =>
			WEB_ADDRESS_VALUE.test(value) || (RETURN_PARAMETER_NAME.test(name) && value.startsWith("/")),
	);
}

function isSubscribeOrSignInPage(address: URL): boolean {
	return SUBSCRIBE_OR_SIGN_IN_SEGMENT.test(address.pathname) && !carriesAnotherPage(address.searchParams);
}

function isHomepage(address: URL): boolean {
	return (
		address.pathname === "/" &&
		!address.hash.includes("/") &&
		[...address.searchParams.keys()].every((name) => TRACKING_PARAMETER_NAME.test(name))
	);
}

function siteHost(address: URL): string {
	return address.hostname.replace(/^(www|m)\./, "");
}

function isAccountPage(address: URL): boolean {
	return (
		ACCOUNT_SITE.test(siteHost(address)) &&
		ACCOUNT_NAME_PATH.test(address.pathname) &&
		!SERVER_FILE_PATH.test(address.pathname) &&
		!SITE_PAGE_PATH.test(address.pathname) &&
		![...address.searchParams.keys()].some((name) => POST_PARAMETER_NAME.test(name))
	);
}

function accountCategory(address: URL): AccountCategory | undefined {
	if (address.hash.includes("/")) return undefined;
	if (PROFILE_PATH.test(address.pathname)) return "profile-address";
	if (isAccountPage(address)) return "account-page";
	return undefined;
}

export function addressCategory(link: {
	submitted: string;
	landed: string | undefined;
}): AddressCategory | undefined {
	const { submitted, landed } = link;
	if (NEWSLETTER_ISSUE_ADDRESS.test(submitted)) return undefined;
	const saveable = validateSaveableUrl(SCHEME_PREFIX.test(submitted) ? submitted : `https://${submitted}`);
	if (saveable.status === "ERROR") return "refused-address";
	if (SIGNED_STORAGE_LINKS.some((signed) => signed.test(submitted))) return "signed-storage-link";
	const parsed = new URL(saveable.url);
	if (isSubscribeOrSignInPage(parsed)) return "subscribe-or-sign-in-page";
	if (isHomepage(parsed)) return "homepage";
	if (PRIVATE_CONVERSATION.test(siteHost(parsed) + parsed.pathname)) return "private-conversation";
	if (SUBSTACK_LIST.test(parsed.hostname + parsed.pathname)) return "substack-list";
	const ownCategory = accountCategory(parsed);
	if (ownCategory !== undefined || landed === undefined) return ownCategory;
	const destination = new URL(landed);
	if (siteHost(destination) === siteHost(parsed)) return undefined;
	return accountCategory(destination);
}

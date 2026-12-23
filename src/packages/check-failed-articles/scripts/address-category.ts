import { validateSaveableUrl } from "@packages/domain/article";

type AddressCategory =
	| "homepage"
	| "subscribe-or-sign-in-page"
	| "refused-address"
	| "signed-storage-link";

const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;
const NEWSLETTER_ISSUE_ADDRESS = /^email:\/\//i;
const CAMPAIGN_TAG_NAME = /^utm_[a-z]+$/;
const SUBSCRIBE_OR_SIGN_IN_SEGMENT = /(^|\/)(subscribe|login|signin|sign-in|signup|sign-up|register)(\/|$)/i;
const RETURN_PARAMETER_NAME = /^(return_?to|dest|redirect|next|ru)$/i;
const WEB_ADDRESS_VALUE = /^https?:\//i;
const SIGNED_STORAGE_LINKS: readonly RegExp[] = [
	/^[^#?]*(?=\?)(?=[^#]*[?&]AWSAccessKeyId=)(?=[^#]*[?&]Signature=)(?=[^#]*[?&]Expires=\d)/i,
	/^[^#?]*(?=\?)(?=[^#]*[?&]X-Amz-Signature=)(?=[^#]*[?&]X-Amz-Expires=\d)/i,
	/^[^#?]*(?=\?)(?=[^#]*[?&]Key-Pair-Id=)(?=[^#]*[?&]Signature=)(?=[^#]*[?&]Expires=\d)/i,
];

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
		[...address.searchParams.keys()].every((name) => CAMPAIGN_TAG_NAME.test(name))
	);
}

export function addressCategory(address: string): AddressCategory | undefined {
	if (NEWSLETTER_ISSUE_ADDRESS.test(address)) return undefined;
	const saveable = validateSaveableUrl(SCHEME_PREFIX.test(address) ? address : `https://${address}`);
	if (saveable.status === "ERROR") return "refused-address";
	if (SIGNED_STORAGE_LINKS.some((signed) => signed.test(address))) return "signed-storage-link";
	const parsed = new URL(saveable.url);
	if (isSubscribeOrSignInPage(parsed)) return "subscribe-or-sign-in-page";
	if (isHomepage(parsed)) return "homepage";
	return undefined;
}

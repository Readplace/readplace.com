import { hasFastlyChallengeMarkers, isAwsWafChallenge, isBlockClassStatus } from "@packages/crawl-article";
import { toFetchHeaders } from "./fetch-headers";

export type IsBotCheck = (document: {
	httpStatus: number;
	headers: Readonly<Record<string, string>>;
	html: string;
}) => boolean;

const REFUSED_DOCUMENT_MARKERS = ["captcha-delivery.com", "px-captcha"];
const ANUBIS_MARKER = '<script id="anubis_challenge"';

export const isBotCheck: IsBotCheck = ({ httpStatus, headers, html }) =>
	headers["cf-mitigated"] === "challenge" ||
	isAwsWafChallenge({ headers: toFetchHeaders(headers) }) ||
	hasFastlyChallengeMarkers(html) ||
	html.includes(ANUBIS_MARKER) ||
	(isBlockClassStatus(httpStatus) && REFUSED_DOCUMENT_MARKERS.some((marker) => html.includes(marker)));

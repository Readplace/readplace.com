import { type IsBotCheck, isBotCheck } from "./bot-check";

type Document = Parameters<IsBotCheck>[0];

const ARTICLE = "<html><body><article><p>The night ferry keeps running through the winter timetable.</p></article></body></html>";

describe("isBotCheck", () => {
	it.each<{ check: string; document: Document }>([
		{ check: "a Cloudflare challenge", document: { httpStatus: 403, headers: { "cf-mitigated": "challenge" }, html: "<title>Just a moment...</title>" } },
		{ check: "an AWS WAF challenge", document: { httpStatus: 202, headers: { "x-amzn-waf-action": "challenge" }, html: "" } },
		{ check: "a Fastly client challenge", document: { httpStatus: 200, headers: {}, html: '<title>Client Challenge</title><script src="/_fs-ch-1T1wmsGaOgGaSxcX/script.js"></script>' } },
		{ check: "an Anubis proof of work", document: { httpStatus: 200, headers: {}, html: '<script id="anubis_challenge" type="application/json">{}</script>' } },
		{ check: "a DataDome device check", document: { httpStatus: 403, headers: {}, html: '<script src="https://ct.captcha-delivery.com/i.js"></script>' } },
		{ check: "a HUMAN press-and-hold", document: { httpStatus: 403, headers: {}, html: '<div id="px-captcha"></div>' } },
	])("recognises $check", ({ document }) => {
		expect(isBotCheck(document)).toBe(true);
	});

	it.each<{ page: string; document: Document }>([
		{ page: "an article", document: { httpStatus: 200, headers: { server: "cloudflare" }, html: ARTICLE } },
		{ page: "an article whose site loads DataDome's script", document: { httpStatus: 200, headers: {}, html: `${ARTICLE}<script src="https://ct.captcha-delivery.com/c.js"></script>` } },
		{ page: "an article that quotes Anubis's markup", document: { httpStatus: 200, headers: {}, html: '<pre>&lt;script id="anubis_challenge" type="application/json"&gt;</pre>' } },
		{ page: "a plain refusal", document: { httpStatus: 403, headers: {}, html: "<h1>Access denied</h1>" } },
	])("does not take $page for one", ({ document }) => {
		expect(isBotCheck(document)).toBe(false);
	});
});

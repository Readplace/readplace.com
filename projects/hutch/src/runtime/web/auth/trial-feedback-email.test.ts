import assert from "node:assert/strict";
import { DEFAULT_LOCALE } from "@packages/translations/locale";
import { pricingPlans } from "@packages/web-shell";
import { parseHTML } from "linkedom";
import { EMAIL_POSTAL_ADDRESS } from "../email-copy";
import { TrialFeedbackEmail } from "./trial-feedback-email";

const baseParams: Parameters<typeof TrialFeedbackEmail>[0] = {
	locale: DEFAULT_LOCALE,
	founderAvatarUrl: "https://static.readplace.com/fayner-brack.jpg",
	savedArticlesCount: 9,
	appOrigin: "https://readplace.com",
	unsubscribeToken: "signed-token",
};
const TRACKING = "utm_source=trial-feedback-email&utm_medium=email&utm_campaign=trial-ended";
const UPGRADE_URL = `https://readplace.com/account/plans?${TRACKING}&utm_content=upgrade`;
const ONE_CLICK_URL = "https://readplace.com/email/queue-digest/unsubscribe?t=signed-token&kind=trial-feedback";
const UNSUBSCRIBE_URL = `${ONE_CLICK_URL}&${TRACKING}&utm_content=unsubscribe`;

const OPENING =
	"Your 14-day Readplace trial has ended, and your account is now on the free plan. Nothing was charged.";
const SWITCHED_OFF = [
	"Newsletters that save themselves. Links from your Readplace Inbox and Gmail newsletters no longer go into your readlists.",
	"Smart Readlists. New saves are no longer sorted into the readlists they fit.",
	"Next read and Past reads. You no longer see what to read next from your library, or what you've already read on the same topic.",
	"Saving without the free plan's daily limits. New links now have a daily limit.",
];

function documentOf(params = baseParams) {
	return parseHTML(TrialFeedbackEmail(params).to("text/html")).document;
}

describe("TrialFeedbackEmail", () => {
	it("says in the subject that the trial ended and features switched off", () => {
		assert.equal(TrialFeedbackEmail(baseParams).subject, "your Readplace trial ended: here's what switched off");
	});

	it("reads as approved in plain text", () => {
		assert.equal(
			TrialFeedbackEmail(baseParams).to("text/plain"),
			[
				`${OPENING} The 9 articles you saved are still yours to read.`,
				"Here's what switched off:",
				SWITCHED_OFF.map((line) => `- ${line}`).join("\n"),
				"Upgrade and they all switch back on: $5 a month, billed yearly, or $10 a month. You pay when you complete the purchase.",
				`Switch them back on: ${UPGRADE_URL}`,
				"Not upgrading? Tell me why in one sentence: a missing feature, the price, or something that didn't work. I read and answer every reply myself.",
				"— Fayner Brack, Founder & CEO",
				`You're getting this because your Readplace trial ended. Stop these emails: ${UNSUBSCRIBE_URL} · Proficient Pty Ltd, ${EMAIL_POSTAL_ADDRESS}`,
			].join("\n\n"),
		);
	});

	it("takes both prices from the plans checkout charges", () => {
		const text = TrialFeedbackEmail(baseParams).to("text/plain");

		assert.ok(
			text.includes(
				`${pricingPlans().yearly.monthlyDisplay} a month, billed yearly, or ${pricingPlans().monthly.periodDisplay}.`,
			),
		);
	});

	it.each([
		{ savedArticlesCount: 0, kept: "You can keep saving new links within daily limits." },
		{ savedArticlesCount: 1, kept: "The article you saved is still yours to read." },
		{ savedArticlesCount: 2, kept: "The 2 articles you saved are still yours to read." },
	])("says what stays after $savedArticlesCount saves", ({ savedArticlesCount, kept }) => {
		const email = TrialFeedbackEmail({ ...baseParams, savedArticlesCount });

		assert.ok(email.to("text/plain").startsWith(`${OPENING} ${kept}\n`));
		const opening = documentOf({ ...baseParams, savedArticlesCount }).querySelector("p");
		assert.equal(opening?.textContent, `${OPENING} ${kept}`);
	});

	it("lists every switched-off feature in the HTML part", () => {
		const items = [...documentOf().querySelectorAll("li")].map((item) => item.textContent);

		assert.deepEqual(items, SWITCHED_OFF);
	});

	it("links the HTML part to the plans page and to unsubscribe, and nowhere else", () => {
		const links = [...documentOf().querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);

		assert.deepEqual(links, [
			["Switch them back on", UPGRADE_URL],
			["Stop these emails", UNSUBSCRIBE_URL],
		]);
	});

	it("carries one-click unsubscribe headers", () => {
		assert.deepEqual(TrialFeedbackEmail(baseParams).headers, {
			"List-Unsubscribe": `<${ONE_CLICK_URL}>`,
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		});
	});

	it("shows the founder's photo", () => {
		const avatar = documentOf().querySelector("img");

		assert.equal(avatar?.getAttribute("src"), baseParams.founderAvatarUrl);
		assert.equal(avatar?.getAttribute("alt"), "Fayner Brack");
	});

	it("escapes a hostile avatar URL", () => {
		const html = TrialFeedbackEmail({ ...baseParams, founderAvatarUrl: 'https://readplace.com/a.jpg?"><b>' }).to("text/html");

		assert.ok(!html.includes('?"><b>'));
	});
});

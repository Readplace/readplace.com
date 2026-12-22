import { DEFAULT_LOCALE } from "@packages/translations/locale";
import {
	TrialReminderEmail,
	trialReminderEmailSubject,
} from "./trial-reminder-email";

const CTA_URL =
	"https://readplace.com/account?utm_source=trial-reminder&utm_medium=email&utm_campaign=trial-preexpiry";

const baseParams: Parameters<typeof TrialReminderEmail>[0] = {
	locale: DEFAULT_LOCALE,
	founderAvatarUrl: "https://readplace.com/fayner-brack.jpg",
	savedArticlesCount: 9,
	ctaUrl: CTA_URL,
};

describe("TrialReminderEmail", () => {
	describe("subject", () => {
		it("names the two-day lead time and carries no exclamation marks", () => {
			expect(trialReminderEmailSubject({ locale: DEFAULT_LOCALE })).toBe(
				"your Readplace trial ends in 2 days",
			);
			expect(trialReminderEmailSubject({ locale: DEFAULT_LOCALE })).not.toContain("!");
		});
	});

	describe("text/plain body", () => {
		it("contains no exclamation marks and is first-person", () => {
			const text = TrialReminderEmail(baseParams).to("text/plain");
			expect(text).not.toContain("!");
			expect(text).toMatch(/\bI\b/);
			expect(text).not.toMatch(/\bwe\b/i);
		});

		it("includes the upgrade CTA URL with the utm attribution", () => {
			const text = TrialReminderEmail(baseParams).to("text/plain");
			expect(text).toContain(`Upgrade: ${CTA_URL}`);
			expect(text).toContain("you can upgrade from your account page");
			expect(text).toContain("utm_source=trial-reminder");
		});

		it("signs off with '— Fayner Brack, Founder & CEO' and nothing after it", () => {
			const text = TrialReminderEmail(baseParams).to("text/plain");
			expect(text.trimEnd().endsWith("— Fayner Brack, Founder & CEO")).toBe(true);
		});

		it("mentions the saved-articles reassurance when count > 0", () => {
			const text = TrialReminderEmail({ ...baseParams, savedArticlesCount: 9 }).to(
				"text/plain",
			);
			expect(text).toContain(
				"Your trial of Readplace ends in 2 days. I don't ask for a card up front, so nothing gets charged. When the trial ends, your account moves to the free plan: the 9 articles you've saved stay, and you can keep saving within daily limits.",
			);
		});

		it("singularises to '1 article' when the user saved one", () => {
			const text = TrialReminderEmail({ ...baseParams, savedArticlesCount: 1 }).to(
				"text/plain",
			);
			expect(text).toContain("the 1 article you've saved stays, and you can keep saving within daily limits.");
		});

		it("omits the saved-articles clause entirely when count is zero", () => {
			const text = TrialReminderEmail({ ...baseParams, savedArticlesCount: 0 }).to(
				"text/plain",
			);
			expect(text).toContain(
				"Your trial of Readplace ends in 2 days. I don't ask for a card up front, so nothing gets charged. When the trial ends, your account moves to the free plan, and you can keep saving within daily limits.",
			);
		});

		it("says what a subscription funds: the running expenses", () => {
			const text = TrialReminderEmail(baseParams).to("text/plain");
			expect(text).toContain(
				"Readplace has no venture capital and shows no ads in the app.",
			);
			expect(text).toContain("A subscription covers the running expenses.");
		});

		it("still says what a subscription funds when the user saved nothing", () => {
			const text = TrialReminderEmail({ ...baseParams, savedArticlesCount: 0 }).to(
				"text/plain",
			);
			expect(text).toContain("Readplace has no venture capital and shows no ads in the app");
		});

		it("makes the funding paragraph precede the subscribe ask, keeping 'if it hasn't' next to its antecedent", () => {
			const text = TrialReminderEmail(baseParams).to("text/plain");
			const funding = text.indexOf("Readplace has no venture capital and shows no ads in the app");
			const earned = text.indexOf("If Readplace has earned a place");
			const hasnt = text.indexOf("If it hasn't, no action needed");
			expect(funding).toBeGreaterThanOrEqual(0);
			expect(funding).toBeLessThan(earned);
			expect(earned).toBeLessThan(hasnt);
		});
	});

	describe("text/html body", () => {
		it("renders the founder avatar with the absolute URL", () => {
			const html = TrialReminderEmail(baseParams).to("text/html");
			expect(html).toContain('src="https://readplace.com/fayner-brack.jpg"');
			expect(html).toContain('alt="Fayner Brack"');
		});

		it("renders the subscribe CTA button pointing at the ctaUrl", () => {
			const html = TrialReminderEmail(baseParams).to("text/html");
			// Handlebars entity-escapes '=' (→ &#x3D;) and '&' (→ &amp;) inside the
			// href; the recipient's client decodes them back to the real URL.
			expect(html).toContain("readplace.com/account?utm_source");
			expect(html).toContain("trial-reminder");
			expect(html).toContain("trial-preexpiry");
			expect(html).toContain(">Keep using Readplace</a>");
		});

		it("produces a complete HTML document with the trial-ends title", () => {
			const html = TrialReminderEmail(baseParams).to("text/html");
			expect(html).toContain("<!DOCTYPE html>");
			expect(html).toContain("</html>");
			expect(html).toContain("Your Readplace trial ends soon");
		});

		it("omits the saved-articles clause entirely when count is zero", () => {
			const html = TrialReminderEmail({ ...baseParams, savedArticlesCount: 0 }).to(
				"text/html",
			);
			expect(html).toContain("your account moves to the free plan, and you can keep saving within daily limits.");
		});

		it("renders the funding paragraph as its own <p>", () => {
			const html = TrialReminderEmail(baseParams).to("text/html");
			expect(html).toMatch(
				/<p[^>]*>Readplace has no venture capital and shows no ads in the app\. A subscription covers the running expenses\.<\/p>/,
			);
		});

		it("still renders the funding paragraph when the user saved nothing", () => {
			const html = TrialReminderEmail({ ...baseParams, savedArticlesCount: 0 }).to(
				"text/html",
			);
			expect(html).toContain("Readplace has no venture capital and shows no ads in the app");
		});
	});
});

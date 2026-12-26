import {
	firstDaysStatement,
	freePlanStatement,
	freePriceStatement,
	priceStatement,
	renewalPrices,
	savesStayStatement,
	upgradeStatement,
} from "./price-statement";

describe("the price statement", () => {
	it("states the trial, then both renewal prices", () => {
		expect(priceStatement()).toBe("The first 14 days include the paid plan, all but Gmail, with no card. Do nothing and your account moves to the free plan. Upgrade and you pay when you complete the purchase: $60 a year ($5 a month, billed yearly) or $10 a month.");
	});

	it("states the renewal prices without the trial clause, for readers whose trial has ended", () => {
		expect(renewalPrices()).toBe("$60 a year ($5 a month, billed yearly) or $10 a month.");
	});

	it("promises that saves outlast the subscription", () => {
		expect(savesStayStatement()).toBe("Your saves stay readable and exportable, even if you stop paying.");
	});

	it("states what the free plan gives, with its daily limits beside the claim", () => {
		expect(freePlanStatement()).toBe(
			"Free to use, with no card: save new links within daily limits and read everything you save.",
		);
	});

	it("states that every new account starts on the paid plan", () => {
		expect(firstDaysStatement()).toBe("Every new account gets the paid plan, all but Gmail, for its first 14 days. If you do nothing, it then moves to the free plan.");
	});

	it("names the five paid features and both prices", () => {
		expect(upgradeStatement()).toBe(
			"Upgrade for the Inbox, Next read, Past reads, readlist purpose filtering and Gmail, without the free plan's daily limits: $60 a year ($5 a month, billed yearly) or $10 a month. You pay when you complete the purchase.",
		);
	});

	it("leads the full offer with the free plan, then the first days, then the upgrade", () => {
		expect(freePriceStatement()).toBe(
			"Free to use, with no card: save new links within daily limits and read everything you save. Every new account gets the paid plan, all but Gmail, for its first 14 days. If you do nothing, it then moves to the free plan. Upgrade for the Inbox, Next read, Past reads, readlist purpose filtering and Gmail, without the free plan's daily limits: $60 a year ($5 a month, billed yearly) or $10 a month. You pay when you complete the purchase.",
		);
	});
});

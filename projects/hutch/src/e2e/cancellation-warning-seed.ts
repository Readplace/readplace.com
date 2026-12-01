import type { Page } from "@playwright/test";

const INSIDE_WARNING_OFFSET_MS = 20 * 24 * 60 * 60 * 1000;

const PINNED_END_DATE = "Mar 1, 2027";

export const CANCELLATION_DATE_PINS = [
	{ selector: "[data-test-subscription-chip] time", text: PINNED_END_DATE },
	{ selector: "[data-test-banner-message] time", text: PINNED_END_DATE },
];

export function cancellationEndInsideWarning(): string {
	return new Date(Date.now() + INSIDE_WARNING_OFFSET_MS).toISOString();
}

export async function pinCancellationEndDate(page: Page): Promise<void> {
	await page.evaluate((pins) => {
		for (const pin of pins) {
			const time = document.querySelector(pin.selector);
			if (!time) throw new Error(`pinned text selector "${pin.selector}" matched nothing`);
			time.textContent = pin.text;
		}
	}, CANCELLATION_DATE_PINS);
}

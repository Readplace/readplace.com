import assert from "node:assert/strict";
import { expect, type Locator, type Page } from "@playwright/test";

const SETTLE_MS = 45000;
const ROUNDING_PX = 1;

type Box = { x: number; y: number; width: number; height: number };

type RailPlace = { rail: Box; jump: Box; railScrollTop: number };

async function placeOf(input: { rail: Locator; jump: Locator }): Promise<RailPlace> {
	const rail = await input.rail.boundingBox();
	const jump = await input.jump.boundingBox();
	assert(rail && jump, "the rail and its Jump link must be laid out");
	const railScrollTop = await input.rail.evaluate((element) => element.scrollTop);
	return { rail, jump, railScrollTop };
}

function expectSameBox(input: { actual: Box; expected: Box; what: string }): void {
	for (const side of ["x", "y", "width", "height"] as const) {
		expect(
			Math.abs(input.actual[side] - input.expected[side]),
			`${input.what} ${side} moved from ${input.expected[side]} to ${input.actual[side]}`,
		).toBeLessThanOrEqual(ROUNDING_PX);
	}
}

export async function jumpFromWhereItSits(input: {
	page: Page;
	rail: Locator;
	jump: Locator;
	mark: Locator;
	neighbours: Locator[];
}): Promise<void> {
	const { page } = input;
	await expect(input.jump).toBeInViewport({ ratio: 1 });
	await expect(input.mark).not.toBeInViewport();
	const scrollYBefore = await page.evaluate(() => window.scrollY);
	const before = await placeOf(input);
	const point = {
		x: before.jump.x + before.jump.width / 2,
		y: before.jump.y + before.jump.height / 2,
	};
	expect(
		await input.jump.evaluate((link, { x, y }) => link.contains(document.elementFromPoint(x, y)), point),
		"the Jump link must take the click before it is pressed",
	).toBe(true);

	await page.mouse.click(point.x, point.y);

	await expect(input.mark).toBeInViewport({ timeout: SETTLE_MS });
	await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: SETTLE_MS }).not.toBe(scrollYBefore);
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	);
	const after = await placeOf(input);
	expectSameBox({ actual: after.rail, expected: before.rail, what: "the rail" });
	expectSameBox({ actual: after.jump, expected: before.jump, what: "the Jump link" });
	expect(after.railScrollTop, "the rail's own scroll").toBe(before.railScrollTop);
	expect(
		await input.jump.evaluate((link, { x, y }) => link.contains(document.elementFromPoint(x, y)), point),
		"the Jump link must still be under the pointer",
	).toBe(true);
	for (const neighbour of input.neighbours) {
		const box = await neighbour.boundingBox();
		assert(box, "every action beside Jump must stay laid out");
		const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		expect(
			await neighbour.evaluate((control, { x, y }) => control.contains(document.elementFromPoint(x, y)), centre),
			"an action beside Jump must still take its own click",
		).toBe(true);
	}
}

import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { DEFAULT_READLIST, READLIST_LABEL_MAX_LENGTH, READLIST_MAX_PER_USER, ReadlistSlugSchema } from "@packages/domain/readlist";
import { READLIST_KIND_ICON } from "../../shared/readlist-kind-icon";
import { buildReaderReadlistFiling } from "./reader-readlist-filing";

const WORK = ReadlistSlugSchema.parse("work");
const LATER = ReadlistSlugSchema.parse("later");
const CREATE = {
	createUrl: "/queue/abc123/create-and-assign?utm_source=reader-readlists&utm_medium=internal&utm_content=create-and-assign",
	maxLength: READLIST_LABEL_MAX_LENGTH,
	popoverId: "reader-readlist-create",
	nameLabel: "Readlist name",
	namePlaceholder: "Enter readlist name",
};

describe("buildReaderReadlistFiling", () => {
	it("offers just the create row when the reader owns no readlists yet", () => {
		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions: [],
			saves: [{}],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		expect(filing.tags).toBeUndefined();
		expect(filing.picker).toEqual({
			assignUrl: "/queue/abc123/assign?swap=filing&utm_source=reader-readlists&utm_medium=internal&utm_content=assign",
			returnTo: "/queue/abc123/view",
			choice: "single",
			options: [],
			filterHtml: "",
			create: CREATE,
		});
	});

	it("marks a Smart Readlist option with its accessible name and leaves a manual one plain", () => {
		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions: [
				{
					slug: WORK,
					label: "Work",
					createdAt: new Date("2026-08-01T00:00:00.000Z"),
					filing: { mode: "smart", purpose: "Engineering practice", revision: 1, effectiveAt: new Date("2026-08-01T00:00:00.000Z") },
				},
				{ slug: LATER, label: "Later", createdAt: new Date("2026-08-01T00:00:00.000Z"), filing: { mode: "manual" } },
			],
			saves: [{}],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		expect(filing.picker?.options).toEqual([
			{ slug: WORK, label: "Work", iconName: READLIST_KIND_ICON.custom, smart: true, accessibleName: "Work, Smart Readlist" },
			{ slug: LATER, label: "Later", iconName: READLIST_KIND_ICON.custom },
		]);
	});

	it("splits owned readlists into tags for memberships and picker options for the rest", () => {
		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions: [
				{ slug: WORK, label: "Work", createdAt: new Date("2026-08-01T00:00:00.000Z") },
				{ slug: LATER, label: "Later", createdAt: new Date("2026-08-01T00:00:00.000Z") },
			],
			saves: [{}, { readlist: WORK }],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		expect(filing.tags).toEqual({
			unassignUrl: "/queue/abc123/unassign?utm_source=reader-readlists&utm_medium=internal&utm_content=unassign",
			returnTo: "/queue/abc123/view",
			tags: [{ slug: WORK, label: "Work" }],
		});
		expect(filing.picker).toEqual({
			assignUrl: "/queue/abc123/assign?swap=filing&utm_source=reader-readlists&utm_medium=internal&utm_content=assign",
			returnTo: "/queue/abc123/view",
			choice: "single",
			options: [{ slug: LATER, label: "Later", iconName: READLIST_KIND_ICON.custom }],
			filterHtml: "",
			create: CREATE,
		});
	});

	it("keeps the create row once every owned readlist already holds the article", () => {
		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions: [
				{ slug: WORK, label: "Work", createdAt: new Date("2026-08-01T00:00:00.000Z") },
				{ slug: LATER, label: "Later", createdAt: new Date("2026-08-01T00:00:00.000Z") },
			],
			saves: [{}, { readlist: WORK }, { readlist: LATER }],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		expect(filing.picker).toEqual({
			assignUrl: "/queue/abc123/assign?swap=filing&utm_source=reader-readlists&utm_medium=internal&utm_content=assign",
			returnTo: "/queue/abc123/view",
			choice: "single",
			options: [],
			filterHtml: "",
			create: CREATE,
		});
		expect(filing.tags?.tags).toEqual([
			{ slug: WORK, label: "Work" },
			{ slug: LATER, label: "Later" },
		]);
	});

	it("drops the create row once the reader is at the readlist cap", () => {
		const definitions = Array.from({ length: READLIST_MAX_PER_USER }, (_unused, index) => ({
			slug: ReadlistSlugSchema.parse(`readlist${index}`),
			label: `Readlist ${index}`,
			createdAt: new Date("2026-08-01T00:00:00.000Z"),
		}));

		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions,
			saves: [{}],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		expect(filing.picker?.create).toBeUndefined();
		expect(filing.picker?.choice).toBe("several");
		expect(filing.picker?.options).toEqual(
			definitions.map(({ slug, label }) => ({ slug, label, iconName: READLIST_KIND_ICON.custom })),
		);
	});

	it("offers ticking several readlists at once when two or more could take the article", () => {
		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions: [
				{ slug: WORK, label: "Work", createdAt: new Date("2026-08-01T00:00:00.000Z") },
				{ slug: LATER, label: "Later", createdAt: new Date("2026-08-01T00:00:00.000Z") },
			],
			saves: [{}],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		expect(filing.picker?.choice).toBe("several");
	});

	it("names every readlist the article sits in, default first, once the confirmation is gated on", () => {
		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions: [
				{ slug: WORK, label: "Work", createdAt: new Date("2026-08-01T00:00:00.000Z") },
				{ slug: LATER, label: "Later", createdAt: new Date("2026-08-01T00:00:00.000Z") },
			],
			saves: [{}, { readlist: LATER }],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: true,
		});

		expect(filing.markStatusConfirmReadlists).toEqual([
			DEFAULT_READLIST,
			{ slug: LATER, label: "Later", closing: false },
		]);
	});

	it("withholds the picker from an article with no default-readlist copy to assign from", () => {
		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions: [
				{ slug: WORK, label: "Work", createdAt: new Date("2026-08-01T00:00:00.000Z") },
				{ slug: LATER, label: "Later", createdAt: new Date("2026-08-01T00:00:00.000Z") },
			],
			saves: [{ readlist: WORK }],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		expect(filing.picker).toBeUndefined();
		expect(filing.tags?.tags).toEqual([{ slug: WORK, label: "Work" }]);
	});

	describe("filing toast", () => {
		const DEEP_WORK = ReadlistSlugSchema.parse("deep-work");
		const DEFINITIONS = [
			{ slug: DEEP_WORK, label: "Deep Work", createdAt: new Date("2026-08-01T00:00:00.000Z") },
			{ slug: LATER, label: "Later", createdAt: new Date("2026-08-01T00:00:00.000Z") },
		];

		it("confirms the filing the flash names, with an Undo that takes the article back out", () => {
			const filing = buildReaderReadlistFiling({
				articleId: "abc123",
				definitions: DEFINITIONS,
				saves: [{}, { readlist: DEEP_WORK }],
				returnTo: "/queue/abc123/view",
				filed: [DEEP_WORK],
				markStatusConfirmGated: false,
			});

			expect(filing.toast).toEqual({
				message: "Added to Deep Work",
				undoUrl: "/queue/abc123/unassign",
				undoFields: { queue: ["deep-work"], returnTo: "/queue/abc123/view" },
			});
		});

		it("confirms every readlist the flash names in one toast, with an Undo that takes the article out of all of them", () => {
			const filing = buildReaderReadlistFiling({
				articleId: "abc123",
				definitions: DEFINITIONS,
				saves: [{}, { readlist: DEEP_WORK }, { readlist: LATER }],
				returnTo: "/queue/abc123/view",
				filed: [DEEP_WORK, LATER],
				markStatusConfirmGated: false,
			});

			expect(filing.toast).toEqual({
				message: "Added to 2 readlists",
				undoUrl: "/queue/abc123/unassign",
				undoFields: { queue: ["deep-work", "later"], returnTo: "/queue/abc123/view" },
			});
		});

		it("confirms only the named readlists that hold the article", () => {
			const filing = buildReaderReadlistFiling({
				articleId: "abc123",
				definitions: DEFINITIONS,
				saves: [{}, { readlist: DEEP_WORK }],
				returnTo: "/queue/abc123/view",
				filed: [DEEP_WORK, LATER],
				markStatusConfirmGated: false,
			});

			expect(filing.toast).toEqual({
				message: "Added to Deep Work",
				undoUrl: "/queue/abc123/unassign",
				undoFields: { queue: ["deep-work"], returnTo: "/queue/abc123/view" },
			});
		});

		it("stays silent when the flash names a readlist that does not hold the article", () => {
			const filing = buildReaderReadlistFiling({
				articleId: "abc123",
				definitions: DEFINITIONS,
				saves: [{}, { readlist: DEEP_WORK }],
				returnTo: "/queue/abc123/view",
				filed: [LATER],
				markStatusConfirmGated: false,
			});

			expect(filing.toast).toBeUndefined();
			expect(filing.tags?.tags).toEqual([{ slug: DEEP_WORK, label: "Deep Work" }]);
		});

		it("stays silent when the flash names no readlist the reader owns", () => {
			const filing = buildReaderReadlistFiling({
				articleId: "abc123",
				definitions: DEFINITIONS,
				saves: [{}, { readlist: DEEP_WORK }],
				returnTo: "/queue/abc123/view",
				filed: [WORK],
				markStatusConfirmGated: false,
			});

			expect(filing.toast).toBeUndefined();
			expect(filing.picker?.options).toEqual([{ slug: LATER, label: "Later", iconName: READLIST_KIND_ICON.custom }]);
		});

		it("stays silent without a flash", () => {
			const filing = buildReaderReadlistFiling({
				articleId: "abc123",
				definitions: DEFINITIONS,
				saves: [{}, { readlist: DEEP_WORK }],
				returnTo: "/queue/abc123/view",
				filed: [],
				markStatusConfirmGated: false,
			});

			expect(filing.toast).toBeUndefined();
			expect(filing.tags?.tags).toEqual([{ slug: DEEP_WORK, label: "Deep Work" }]);
		});
	});

	it("offers a filter above the picker once more than ten readlists could take the article", () => {
		const definitions = Array.from({ length: 11 }, (_unused, index) => ({ slug: ReadlistSlugSchema.parse(`list-${index}`), label: `List ${index}`, createdAt: new Date("2026-01-01T00:00:00.000Z") }));

		const filing = buildReaderReadlistFiling({
			articleId: "abc123",
			definitions,
			saves: [{}],
			returnTo: "/queue/abc123/view",
			filed: [],
			markStatusConfirmGated: false,
		});

		const filter = new JSDOM(`<ul>${filing.picker?.filterHtml}</ul>`).window.document.querySelector("[data-test-readlist-filter]");
		assert(filter, "the picker must carry a filter");
		expect(filter.tagName).toBe("LI");
	});
});

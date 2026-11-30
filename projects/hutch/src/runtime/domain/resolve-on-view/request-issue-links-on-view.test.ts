import assert from "node:assert/strict";
import { ANONYMOUS_VIEWER, type Viewer } from "@packages/domain/article";
import { emailIssueArticleUrl, InboxAddressSchema, type InboxEmailStore, LinkSweepIdSchema, MessageIdSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import type { Logger } from "@packages/logger";
import { initInMemoryInboxEmail } from "@packages/test-fixtures/providers/inbox-email";
import type { IssueLinksOnViewSurface, PublishRecrawlEmailIssueLinks } from "@packages/provider-contracts/events";
import { initRequestIssueLinksOnView, neverRecrawlIssueLinks, skipIssueLinksOnView } from "./request-issue-links-on-view";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const OWNER = UserIdSchema.parse("owner-1");
const OTHER = UserIdSchema.parse("other-1");
const FIRST = "2026-11-28T09:00:00.000Z#<first@news.test>";
const SECOND = "2026-11-28T10:00:00.000Z#<second@news.test>";
const SWEEP_IDS = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"].map((id) => LinkSweepIdSchema.parse(id));
const OWNER_VIEWER: Viewer = { kind: "reader", userId: OWNER };

function issueUrl(receivedAtMessageId: string, userId = OWNER): string {
	return emailIssueArticleUrl({ userId, receivedAtMessageId });
}

async function setup(overrides: { paid?: boolean; publishFails?: boolean; claimThrows?: boolean; accessThrows?: boolean } = {}) {
	const store = initInMemoryInboxEmail();
	for (const receivedAtMessageId of [FIRST, SECOND]) {
		await store.putEmail({
			userId: OWNER,
			senderEmail: "news@news.test",
			receivedAt: receivedAtMessageId.split("#")[0],
			messageId: MessageIdSchema.parse(receivedAtMessageId.split("#")[1]),
			receivedAtMessageId,
			recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"),
			subject: "Weekly",
			status: "received",
			rawEmailS3Key: "raw",
			bodyS3Key: "body",
			linkCounts: undefined,
		});
	}
	const published: Parameters<PublishRecrawlEmailIssueLinks>[0][] = [];
	const logger: Logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
	const ids = [...SWEEP_IDS];
	const claimLinkSweep: InboxEmailStore["claimLinkSweep"] = overrides.claimThrows
		? async () => {
				throw new Error("dynamodb down");
			}
		: store.claimLinkSweep;
	const request = initRequestIssueLinksOnView({
		claimLinkSweep,
		releaseLinkSweep: store.releaseLinkSweep,
		publishRecrawlEmailIssueLinks: async (detail) => {
			if (overrides.publishFails) throw new Error("eventbridge down");
			published.push(detail);
		},
		hasPreviewAccess: async () => {
			if (overrides.accessThrows) throw new Error("subscriptions down");
			return overrides.paid ?? true;
		},
		newSweepId: () => {
			const id = ids.shift();
			assert(id, "the test supplies enough sweep ids");
			return id;
		},
		logger,
		now: () => NOW,
	});
	return { store, published, logger, request };
}

describe("initRequestIssueLinksOnView", () => {
	it.each<{ name: string; surface: IssueLinksOnViewSurface; viewer: Viewer; urls: string[]; expected: string[] }>([
		{ name: "a readlist page admits the owner's issue", surface: "readlist-html", viewer: OWNER_VIEWER, urls: ["https://a.test/story", issueUrl(FIRST)], expected: [FIRST] },
		{ name: "a Siren listing admits the owner's issue", surface: "readlist-siren", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)], expected: [FIRST] },
		{ name: "a reader open admits a ready parent", surface: "reader", viewer: OWNER_VIEWER, urls: [issueUrl(SECOND)], expected: [SECOND] },
		{ name: "two issues on one page are both admitted", surface: "readlist-html", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST), issueUrl(SECOND)], expected: [FIRST, SECOND] },
		{ name: "a duplicate row is admitted once", surface: "readlist-html", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST), issueUrl(FIRST)], expected: [FIRST] },
		{ name: "another reader's issue is ignored", surface: "readlist-html", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST, OTHER)], expected: [] },
		{ name: "an anonymous viewer admits nothing", surface: "reader", viewer: ANONYMOUS_VIEWER, urls: [issueUrl(FIRST)], expected: [] },
		{ name: "a page without issues admits nothing", surface: "readlist-html", viewer: OWNER_VIEWER, urls: ["https://a.test/story"], expected: [] },
	])("$name", async ({ surface, viewer, urls, expected }) => {
		const { published, logger, request } = await setup();

		await request({ surface, viewer, urls });

		expect(published.map((detail) => detail.receivedAtMessageId)).toEqual(expected);
		expect(published.every((detail) => detail.surface === surface && detail.userId === OWNER)).toBe(true);
		expect(logger.info).toHaveBeenCalledWith("[IssueLinksOnView] requested", expect.objectContaining({ surface, seen: urls.length, claimed: expected.length }));
	});

	it("claims the sweep with a lease and leaves a second view within the lease unadmitted", async () => {
		const { store, published, logger, request } = await setup();

		await request({ surface: "reader", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)] });
		await request({ surface: "reader", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)] });

		expect(published).toEqual([{ userId: OWNER, receivedAtMessageId: FIRST, sweepId: SWEEP_IDS[0], surface: "reader" }]);
		expect((await store.findLinkSweep({ userId: OWNER, receivedAtMessageId: FIRST }))?.sweep).toEqual({
			sweepId: SWEEP_IDS[0],
			leaseUntil: "2026-11-29T12:45:00.000Z",
			completedAt: undefined,
			cursor: undefined,
		});
		expect(logger.info).toHaveBeenLastCalledWith("[IssueLinksOnView] requested", expect.objectContaining({ claimed: 0, notClaimed: 1 }));
	});

	it("admits nothing for an owner without paid features", async () => {
		const { store, published, logger, request } = await setup({ paid: false });

		await request({ surface: "readlist-html", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)] });

		expect(published).toEqual([]);
		expect(await store.findLinkSweep({ userId: OWNER, receivedAtMessageId: FIRST })).toEqual({ removed: false, sweep: undefined });
		expect(logger.info).toHaveBeenCalledWith("[IssueLinksOnView] requested", expect.objectContaining({ entitled: false, issues: 1 }));
	});

	it("releases the sweep when the publish fails", async () => {
		const { store, published, logger, request } = await setup({ publishFails: true });

		await request({ surface: "reader", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)] });

		expect(published).toEqual([]);
		expect((await store.findLinkSweep({ userId: OWNER, receivedAtMessageId: FIRST }))?.sweep?.leaseUntil).toBeUndefined();
		expect(logger.error).toHaveBeenCalledWith("[IssueLinksOnView] publish failed", expect.objectContaining({ receivedAtMessageId: FIRST, sweepId: SWEEP_IDS[0] }));
		expect(logger.info).toHaveBeenCalledWith("[IssueLinksOnView] requested", expect.objectContaining({ publishFailed: 1 }));
	});

	it("logs a thrown store error and resolves", async () => {
		const { published, logger, request } = await setup({ claimThrows: true });

		await expect(request({ surface: "readlist-html", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)] })).resolves.toBeUndefined();

		expect(published).toEqual([]);
		expect(logger.error).toHaveBeenCalledWith("[IssueLinksOnView] admission failed", expect.objectContaining({ receivedAtMessageId: FIRST }));
		expect(logger.info).toHaveBeenCalledWith("[IssueLinksOnView] requested", expect.objectContaining({ failed: 1 }));
	});

	it("logs a thrown access error and resolves", async () => {
		const { published, logger, request } = await setup({ accessThrows: true });

		await expect(request({ surface: "reader", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)] })).resolves.toBeUndefined();

		expect(published).toEqual([]);
		expect(logger.error).toHaveBeenCalledWith("[IssueLinksOnView] request failed", expect.objectContaining({ surface: "reader" }));
	});

	it("the disabled admission does nothing", async () => {
		await expect(skipIssueLinksOnView({ surface: "reader", viewer: OWNER_VIEWER, urls: [issueUrl(FIRST)] })).resolves.toBeUndefined();
	});
});

describe("neverRecrawlIssueLinks", () => {
	it("admits no sweep for any owner", async () => {
		await expect(neverRecrawlIssueLinks(OWNER)).resolves.toBe(false);
	});
});

import { UserIdSchema } from "../user";
import {
	LinkSweepIdSchema,
	type LinkPreviewAttempt,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
	type StoredInboxEmailLink,
	linkSweepClaimable,
	previewAttemptEligibility,
	safeIssueLinkHref,
	verifiedPublisherDestination,
} from "./email-link-preview-attempt";
import { EmailLinkOrdinalSchema } from "./inbox-email-link.schema";

const now = new Date("2026-11-29T12:00:00.000Z");
const tracker = "https://substack.com/redirect/abc123";
const publisher = "https://example.com/essays/on-managers";

function link(overrides: Partial<StoredInboxEmailLink>): StoredInboxEmailLink {
	return {
		userId: UserIdSchema.parse("reader-1"),
		receivedAtMessageId: "2026-11-28T08:00:00.000Z#msg-1",
		ordinal: EmailLinkOrdinalSchema.parse("0003"),
		url: tracker,
		resolvedUrl: undefined,
		status: "failed",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: "blocked",
		skipReason: undefined,
		anchorText: "On managers",
		previewAttempt: undefined,
		...overrides,
	};
}

function attempt(overrides: Partial<LinkPreviewAttempt>): LinkPreviewAttempt {
	return {
		generation: PreviewAttemptGenerationSchema.parse(1),
		attemptId: PreviewAttemptIdSchema.parse("6f9b0c1e-2d3a-4b5c-8d7e-9f0a1b2c3d4e"),
		sweepId: LinkSweepIdSchema.parse("0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e"),
		state: "settled",
		claimedAt: "2026-11-27T11:00:00.000Z",
		leaseUntil: "2026-11-27T14:00:00.000Z",
		settledAt: "2026-11-27T11:05:00.000Z",
		outcome: "blocked",
		...overrides,
	};
}

describe("previewAttemptEligibility", () => {
	it.each([
		["a skipped link", link({ status: "skipped", skipReason: "llm-ad" }), { kind: "not-needed", reason: "excluded" }],
		["a link that is not saveable", link({ url: "mailto:editor@example.com" }), { kind: "not-needed", reason: "not-saveable" }],
		["a webmail link", link({ url: "https://mail.google.com/mail/u/0/" }), { kind: "not-needed", reason: "non-article-host" }],
		["an unsubscribe action link", link({ url: "https://example.com/unsubscribe?u=1" }), { kind: "not-needed", reason: "action-link" }],
		["an import preview still pending", link({ status: "pending", failureReason: undefined }), { kind: "import-pending" }],
		["a pending row a demand attempt owns", link({ status: "pending", failureReason: undefined, previewAttempt: attempt({ state: "in-flight" }) }), { kind: "in-flight" }],
		["a failed preview with a verified destination", link({ resolvedUrl: publisher }), { kind: "not-needed", reason: "resolved" }],
		["a direct publisher that crawled", link({ url: publisher, status: "crawled", failureReason: undefined }), { kind: "not-needed", reason: "direct-success" }],
		["a crawled tracker without a destination", link({ status: "crawled", failureReason: undefined, title: "Managers" }), { kind: "eligible" }],
		["a crawled tracker whose destination is another tracker", link({ status: "crawled", failureReason: undefined, resolvedUrl: "https://share.google/AbCdEf_12-3" }), { kind: "eligible" }],
		["a legacy blocked preview", link({}), { kind: "eligible" }],
		["an authoritative not-found", link({ failureReason: "not-found" }), { kind: "not-needed", reason: "terminal" }],
		["an attempt still holding its lease", link({ previewAttempt: attempt({ state: "in-flight", leaseUntil: "2026-11-29T13:00:00.000Z" }) }), { kind: "in-flight" }],
		["an attempt whose lease expired", link({ previewAttempt: attempt({ state: "in-flight", leaseUntil: "2026-11-29T11:00:00.000Z" }) }), { kind: "eligible" }],
		["an attempt settled inside the cooldown", link({ previewAttempt: attempt({ settledAt: "2026-11-28T12:00:00.000Z" }) }), { kind: "cooling-down" }],
		["an attempt settled exactly at the cooldown boundary", link({ previewAttempt: attempt({ settledAt: "2026-11-28T12:00:00.000Z" }) }), { kind: "cooling-down" }],
		["an attempt settled just before the cooldown boundary", link({ previewAttempt: attempt({ settledAt: "2026-11-28T11:59:59.999Z" }) }), { kind: "eligible" }],
		["an attempt settled without a settle time uses its claim time", link({ previewAttempt: attempt({ settledAt: undefined, claimedAt: "2026-11-29T10:00:00.000Z" }) }), { kind: "cooling-down" }],
		["an attempt that ended on a prohibited target", link({ previewAttempt: attempt({ outcome: "prohibited" }) }), { kind: "not-needed", reason: "terminal" }],
		["an attempt settled without an outcome after the cooldown", link({ previewAttempt: attempt({ outcome: undefined }) }), { kind: "eligible" }],
	])("%s", (_name, row, expected) => {
		expect(previewAttemptEligibility({ link: row, now })).toEqual(expected);
	});
});

describe("verifiedPublisherDestination", () => {
	it.each([
		["no final URL", undefined, undefined],
		["a publisher page", publisher, publisher],
		["a final URL that is still a tracker", "https://share.google/AbCdEf_12-3", undefined],
		["a non-http final URL", "javascript:alert(1)", undefined],
		["a private address", "http://169.254.169.254/latest/meta-data", undefined],
		["the original URL with only a fragment added", `${tracker}#top`, undefined],
	])("%s", (_name, finalUrl, expected) => {
		expect(verifiedPublisherDestination({ url: tracker, finalUrl })).toBe(expected);
	});
});

it("verifies a destination when the original link is not an http URL", () => {
	expect(verifiedPublisherDestination({ url: "mailto:editor@example.com", finalUrl: publisher })).toBe(publisher);
});

describe("safeIssueLinkHref", () => {
	it.each([
		["no destination keeps the original", undefined, tracker],
		["a safe destination is followed", publisher, publisher],
		["a script destination keeps the original", "javascript:alert(1)", tracker],
		["a private destination keeps the original", "http://127.0.0.1/admin", tracker],
	])("%s", (_name, resolvedUrl, expected) => {
		expect(safeIssueLinkHref({ url: tracker, resolvedUrl })).toBe(expected);
	});
});

describe("linkSweepClaimable", () => {
	const sweepId = LinkSweepIdSchema.parse("0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e");
	it.each([
		["an issue never swept", undefined, true],
		["a sweep holding its lease", { sweepId, leaseUntil: "2026-11-29T12:30:00.000Z", completedAt: undefined, cursor: undefined }, false],
		["a sweep whose lease expired", { sweepId, leaseUntil: "2026-11-29T11:30:00.000Z", completedAt: undefined, cursor: undefined }, true],
		["a sweep completed inside the cooldown", { sweepId, leaseUntil: undefined, completedAt: "2026-11-29T01:00:00.000Z", cursor: undefined }, false],
		["a sweep completed exactly at the cooldown boundary", { sweepId, leaseUntil: undefined, completedAt: "2026-11-28T12:00:00.000Z", cursor: undefined }, false],
		["a sweep completed before the cooldown", { sweepId, leaseUntil: undefined, completedAt: "2026-11-28T11:00:00.000Z", cursor: undefined }, true],
	])("%s", (_name, sweep, expected) => {
		expect(linkSweepClaimable({ sweep, now })).toBe(expected);
	});
});

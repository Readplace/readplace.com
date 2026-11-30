import {
	EmailLinkOrdinalSchema,
	type LinkPreviewAttempt,
	type LinkSweepState,
	LinkSweepIdSchema,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
	type StoredInboxEmailLink,
} from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { type IssueLinksExtraction, issueLinksActivity } from "./issue-links-activity";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const LATER = "2026-11-29T13:00:00.000Z";
const EARLIER = "2026-11-29T11:59:00.000Z";
const LONG_AGO = "2020-01-01T00:00:00.000Z";
const SWEEP_ID = LinkSweepIdSchema.parse("00000000-0000-4000-8000-000000000001");

function attempt(overrides: Partial<LinkPreviewAttempt>): LinkPreviewAttempt {
	return {
		generation: PreviewAttemptGenerationSchema.parse(1),
		attemptId: PreviewAttemptIdSchema.parse("00000000-0000-4000-8000-0000000000a1"),
		sweepId: SWEEP_ID,
		state: "in-flight",
		claimedAt: EARLIER,
		leaseUntil: LATER,
		settledAt: undefined,
		outcome: undefined,
		...overrides,
	};
}

function link(overrides: Partial<StoredInboxEmailLink> = {}): StoredInboxEmailLink {
	return {
		userId: UserIdSchema.parse("reader-1"),
		receivedAtMessageId: "2026-11-28T09:00:00.000Z#<m@x>",
		ordinal: EmailLinkOrdinalSchema.parse("0000"),
		url: "https://a.test/story",
		resolvedUrl: undefined,
		status: "failed",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: undefined,
		anchorText: undefined,
		previewAttempt: undefined,
		...overrides,
	};
}

function sweep(overrides: Partial<LinkSweepState>): LinkSweepState {
	return { sweepId: SWEEP_ID, leaseUntil: undefined, completedAt: undefined, cursor: undefined, ...overrides };
}

describe("issueLinksActivity", () => {
	it.each<{ name: string; extraction: IssueLinksExtraction; links: StoredInboxEmailLink[]; sweep: LinkSweepState | undefined; sweepAdmissible?: boolean; outstanding: boolean; settled: boolean }>([
		{ name: "extraction still pending", extraction: "pending", links: [], sweep: undefined, outstanding: true, settled: false },
		{ name: "a direct link that crawled", extraction: "finished", links: [link({ status: "crawled", title: "Story" })], sweep: undefined, outstanding: false, settled: true },
		{ name: "the sweep lease is active", extraction: "finished", links: [], sweep: sweep({ leaseUntil: LATER }), outstanding: true, settled: false },
		{ name: "an unexpired attempt is in flight", extraction: "finished", links: [link({ previewAttempt: attempt({}) })], sweep: sweep({ leaseUntil: EARLIER }), outstanding: true, settled: false },
		{ name: "an import preview is still pending", extraction: "finished", links: [link({ status: "pending" })], sweep: undefined, outstanding: true, settled: false },
		{ name: "an expired attempt with a claimable sweep revalidates", extraction: "finished", links: [link({ previewAttempt: attempt({ leaseUntil: EARLIER }) })], sweep: undefined, outstanding: false, settled: false },
		{ name: "an unresolved link whose sweep is cooling down", extraction: "finished", links: [link()], sweep: sweep({ completedAt: EARLIER }), outstanding: false, settled: true },
		{ name: "an unresolved link whose cooldown expired", extraction: "finished", links: [link()], sweep: sweep({ completedAt: LONG_AGO }), outstanding: false, settled: false },
		{ name: "an unresolved link no sweep can be admitted for", extraction: "finished", links: [link()], sweep: undefined, sweepAdmissible: false, outstanding: false, settled: true },
		{ name: "an expired attempt no sweep can be admitted for", extraction: "finished", links: [link({ previewAttempt: attempt({ leaseUntil: EARLIER }) })], sweep: undefined, sweepAdmissible: false, outstanding: false, settled: true },
		{ name: "a settled terminal attempt", extraction: "failed", links: [link({ previewAttempt: attempt({ state: "settled", settledAt: EARLIER, outcome: "not-found" }) })], sweep: undefined, outstanding: false, settled: true },
	])("$name", ({ extraction, links, sweep: state, sweepAdmissible = true, outstanding, settled }) => {
		const activity = issueLinksActivity({ links, extraction, sweep: state, sweepAdmissible, now: NOW });

		expect(activity.outstanding).toBe(outstanding);
		expect(activity.settled).toBe(settled);
	});

	it("changes the revision when a link's destination, title or attempt changes, and keeps it otherwise", () => {
		const revisionOf = (links: StoredInboxEmailLink[], state?: LinkSweepState) =>
			issueLinksActivity({ links, extraction: "finished", sweep: state, sweepAdmissible: true, now: NOW }).revision;
		const base = revisionOf([link()]);

		expect(revisionOf([link()])).toBe(base);
		expect(revisionOf([link({ resolvedUrl: "https://publisher.test/story" })])).not.toBe(base);
		expect(revisionOf([link({ title: "Story" })])).not.toBe(base);
		expect(revisionOf([link({ previewAttempt: attempt({}) })])).not.toBe(base);
		expect(revisionOf([link()], sweep({ leaseUntil: LATER }))).not.toBe(base);
		expect(revisionOf([link()], sweep({ completedAt: EARLIER }))).not.toBe(base);
	});
});

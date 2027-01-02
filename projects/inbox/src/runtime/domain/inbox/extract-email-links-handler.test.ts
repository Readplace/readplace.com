import assert from "node:assert/strict";
import type { SaveProvenance } from "@packages/domain/article";
import {
	AliasNameSchema,
	amendEmailSelection,
	deriveSanitizedBody,
	type EmailLinkOrdinal,
	type EmailOutputKey,
	type EmailOutputSelection,
	ISSUE_OUTPUT_KEY,
	formatEmailLinkOrdinal,
	emailMatchBatch,
	isEmailSavedToAll,
	linkOutputKey,
	EmailLinkOrdinalSchema,
	type InboxAddressEntry,
	InboxAddressSchema,
	type InboxAddressStore,
	type InboxEmailEntry,
	type InboxEmailLinkCounts,
	InboxTokenSchema,
	MessageIdSchema,
	type ParseEmailResult,
} from "@packages/domain/inbox";
import {
	DEFAULT_READLIST_SLUG,
	type ReadlistSlug,
	ReadlistSlugSchema,
} from "@packages/domain/readlist";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import { type EmailReceivedDetail, EmailLinksFilteredEvent } from "@packages/infra-components";
import { Logger, noopLogger } from "@packages/logger";
import type { ReadlistDefinitionData } from "@packages/provider-contracts/article-store";
import type { SubscriptionRecord } from "@packages/provider-contracts/subscription-providers";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initDeliverIssueMatches } from "./deliver-issue-matches";
import { initExtractEmailLinksHandler } from "./extract-email-links-handler";
import type { FindSocialProfileRedirects } from "./find-social-profile-redirects";
import { initExtractEmailLinksDlqHandler } from "./extract-email-links-dlq-handler";
import { initRecordEmailLinksFilteredHandler } from "./record-email-links-filtered-handler";
import type {
	EmailLinkTriageCategory,
	TriageEmailLinks,
} from "./triage-email-links";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const RECEIVED_AT = "2026-06-24T09:00:00.000Z";
const RAM = `${RECEIVED_AT}#<m@x>`;
const DIGEST_DELIVERY = { channel: "inbox", receivedAtMessageId: RAM, inboxAddress: "in-3f9a2c@read.place" };
const DIGEST_PROVENANCE = { kind: "email", senderEmail: "news@example.com", delivery: DIGEST_DELIVERY, subject: "Digest" };
const RAW_KEY = "inbound/ses-msg-1";
const NOW = "2026-06-24T10:00:00.000Z";
const WORK = ReadlistSlugSchema.parse("a1b2c3d4");
const FREE_SUBSCRIPTION = {
	userId: USER,
	provider: "stripe" as const,
	status: "cancelled" as const,
	createdAt: RECEIVED_AT,
	updatedAt: RECEIVED_AT,
};

function makeInboxAddress(
	overrides: Partial<InboxAddressEntry> = {},
): InboxAddressEntry {
	return {
		address: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		userId: USER,
		name: AliasNameSchema.parse("in"),
		token: InboxTokenSchema.parse("3f9a2c"),
		createdAt: RECEIVED_AT,
		disabledAt: undefined,
		purpose: "user-alias",
		readlist: undefined,
		deliveryMode: undefined,
		...overrides,
	};
}

function makeEmail(overrides: Partial<InboxEmailEntry> = {}): InboxEmailEntry {
	return {
		userId: USER,
		receivedAtMessageId: RAM,
		messageId: MessageIdSchema.parse("<m@x>"),
		recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		senderEmail: "news@example.com",
		subject: "Digest",
		status: "received",
		receivedAt: RECEIVED_AT,
		rawEmailS3Key: RAW_KEY,
		bodyS3Key: "content/m/content.html",
		linkCounts: undefined,
		...overrides,
	};
}

function parsedOk(
	html: string,
	listUnsubscribeUrls: string[] = [],
): ParseEmailResult {
	return {
		ok: true,
		email: {
			from: "news@example.com",
			fromName: "Example News",
			subject: "Digest",
			text: "",
			html,
			messageId: MessageIdSchema.parse("<m@x>"),
			receivedAt: RECEIVED_AT,
			inlineImages: [],
			listUnsubscribeUrls,
			googleAddressConfirmation: undefined,
		},
	};
}

function eventBody(
	over: Partial<{
		userId: string;
		receivedAtMessageId: string;
		origin: EmailReceivedDetail["origin"];
		routing: EmailReceivedDetail["routing"];
	}> = {},
	time?: string,
): string {
	return JSON.stringify({
		time,
		detail: {
			userId: over.userId ?? USER,
			receivedAtMessageId: over.receivedAtMessageId ?? RAM,
			recipientAddress: "in-3f9a2c@read.place",
			origin: over.origin ?? "receive",
			routing: over.routing ?? { kind: "inbox", deliveryMode: "links" },
		},
	});
}

function makeHarness(opts?: {
	getEmail?: (input: {
		userId: UserId;
		receivedAtMessageId: string;
	}) => Promise<InboxEmailEntry | undefined>;
	readRawEmail?: (s3Key: string) => Promise<Buffer | undefined>;
	parseEmail?: () => Promise<ParseEmailResult>;
	triageEmailLinks?: TriageEmailLinks;
	socialProfileRedirects?: string[];
	derivedHtml?: string;
	maxLinks?: number;
	subscription?: SubscriptionRecord;
	inboxAddress?: InboxAddressEntry;
	findInboxAddress?: InboxAddressStore["findByAddress"];
	failMeta?: boolean;
	failCustomPublish?: boolean;
	frozenSelection?: EmailOutputSelection;
	savedOutputs?: Set<EmailOutputKey>;
	completionMissing?: boolean;
	readlistDefinitions?: ReadlistDefinitionData[];
}) {
	const definitionReads: UserId[] = [];
	let storedSelection = opts?.frozenSelection;
	const selectionWrites: EmailOutputSelection[] = [];
	const outputsSelected: { userId: UserId; receivedAtMessageId: string; outputCount: number }[] = [];
	const correlations: { kind: "submit" | "issue"; outputKey: string; url?: string }[] = [];
	const completionReads: { userId: UserId; receivedAtMessageId: string }[] = [];
	const linkStore = initInMemoryInboxEmailLink();
	const subscriptionReads: UserId[] = [];
	const published: { ordinal: EmailLinkOrdinal; url: string }[] = [];
	const submitRequestTimes: string[] = [];
	const submitted: { userId: UserId; url: string; readlist: ReadlistSlug }[] =
		[];
	const triaged: Parameters<
		Parameters<
			typeof initExtractEmailLinksHandler
		>[0]["publishEmailLinksTriaged"]
	>[0][] = [];
	const issues: Omit<
		Parameters<
			Parameters<
				typeof initExtractEmailLinksHandler
			>[0]["publishSaveEmailIssue"]
		>[0],
		"emailOutput"
	>[] = [];
	const addressReads: string[] = [];
	const continuations: EmailReceivedDetail[] = [];
	const resumed: EmailReceivedDetail[] = [];
	const heldNotices: {
		userId: UserId;
		receivedAtMessageId: string;
		inboxAddress: string;
	}[] = [];
	const firstInboxNotices: Parameters<
		Parameters<typeof initExtractEmailLinksHandler>[0]["publishFirstInboxEmailNotice"]
	>[0][] = [];
	const publishOrder: (
		| "notice"
		| "first-notice"
		| "preview"
		| "submit"
		| "triaged"
		| "issue"
	)[] = [];
	const triageCalls: Parameters<TriageEmailLinks>[0][] = [];
	const redirectChecks: Parameters<FindSocialProfileRedirects>[0][] = [];
	const deriveInputs: { rehostedRemoteImages: Record<string, string> }[] = [];
	const countsWrites: InboxEmailLinkCounts[] = [];
	const writeOrder: ("counts" | "meta")[] = [];

	const everythingIsAnArticle: TriageEmailLinks = async (input) => {
		triageCalls.push(input);
		return {
			status: "triaged",
			categories: new Map(
				input.links.map((link) => [link.ordinal, "article" as const]),
			),
		};
	};

	const amendSelection: Parameters<typeof initExtractEmailLinksHandler>[0]["amendSelection"] = async ({ change }) => {
		assert(storedSelection);
		storedSelection = amendEmailSelection(storedSelection, change);
		return storedSelection;
	};
	const buildHandler = (maxLinks: number) => initExtractEmailLinksHandler({
		getEmail: opts?.getEmail ?? (async () => makeEmail()),
		readRawEmail: opts?.readRawEmail ?? (async () => Buffer.from("raw eml")),
		parseEmail: opts?.parseEmail ?? (async () => parsedOk("<p>body</p>")),
		deriveSanitizedBody: (input) => {
			deriveInputs.push({ rehostedRemoteImages: input.rehostedRemoteImages });
			return opts?.derivedHtml ?? "";
		},
		putLink: linkStore.putLink,
		getLink: linkStore.getLink,
		listLinksByEmail: linkStore.listLinksByEmail,
		findLinksMeta: linkStore.findLinksMeta,
		markWindowDispatched: linkStore.markWindowDispatched,
		putLinksMeta: async (input) => {
			writeOrder.push("meta");
			if (opts?.failMeta) throw new Error("metadata write failed");
			await linkStore.putLinksMeta(input);
		},
		setEmailLinkCounts: async ({ linkCounts }) => {
			writeOrder.push("counts");
			countsWrites.push(linkCounts);
		},
		publishCrawlPreview: async ({ ordinal, url }) => {
			publishOrder.push("preview");
			published.push({ ordinal, url });
		},
		saveInboxLink: async ({ saveAttemptId: _saveAttemptId, emailOutput, requestedAt, ...input }) => {
			publishOrder.push("submit");
			submitRequestTimes.push(requestedAt);
			submitted.push(input);
			correlations.push({ kind: "submit", outputKey: emailOutput.outputKey, url: input.url });
		},
		publishEmailLinksTriaged: async (input) => {
			publishOrder.push("triaged");
			triaged.push(input);
			if (opts?.failCustomPublish) throw new Error("custom publication failed");
		},
		publishSaveEmailIssue: async ({ emailOutput, ...input }) => {
			publishOrder.push("issue");
			issues.push(input);
			correlations.push({ kind: "issue", outputKey: emailOutput.outputKey });
		},
		findCompletion: async (key) => {
			completionReads.push(key);
			return opts?.completionMissing === true ? undefined : ({ selection: storedSelection, savedOutputs: opts?.savedOutputs ?? new Set(), origins: [] });
		},
		selectOutputs: async ({ selection }) => {
			selectionWrites.push(selection);
			storedSelection ??= selection;
			return storedSelection;
		},
		publishEmailOutputsSelected: async (input) => {
			outputsSelected.push(input);
		},
		amendSelection,
		enqueueContinuation: async (detail) => { continuations.push(detail); },
		publishExtraction: async (detail) => { resumed.push(detail); },
		publishSaveHeldNotice: async (input) => {
			publishOrder.push("notice");
			heldNotices.push(input);
		},
		publishFirstInboxEmailNotice: async (input) => {
			publishOrder.push("first-notice");
			firstInboxNotices.push(input);
		},
		findSubscriptionByUserId: async (userId) => {
			subscriptionReads.push(UserIdSchema.parse(userId));
			return opts?.subscription;
		},
		findInboxAddress:
			opts?.findInboxAddress ??
			(async (address) => {
				addressReads.push(address);
				return opts?.inboxAddress ?? makeInboxAddress();
			}),
		listReadlistDefinitions: async (userId) => {
			definitionReads.push(userId);
			return opts?.readlistDefinitions ?? [
				{ slug: WORK, label: "Work", createdAt: new Date(NOW) },
				{
					slug: ReadlistSlugSchema.parse("science"),
					label: "Science",
					createdAt: new Date(NOW),
				},
			];
		},
		now: () => new Date(NOW),
		triageEmailLinks: opts?.triageEmailLinks ?? everythingIsAnArticle,
		findSocialProfileRedirects: async (input) => {
			redirectChecks.push(input);
			return new Set(opts?.socialProfileRedirects);
		},
		logger: Logger.from(noopLogger),
		maxLinks,
		appOrigin: "https://readplace.com",
	});

	const run = (body: string, maxLinks = opts?.maxLinks ?? 300) =>
		buildHandler(maxLinks)(
			buildSqsEvent([{ messageId: "rec-1", body }]),
			buildLambdaContext(),
			() => {},
		);

	return {
		linkStore,
		published,
		submitted,
		triaged,
		issues,
		addressReads,
		continuations,
		resumed,
		heldNotices,
		firstInboxNotices,
		triageCalls,
		redirectChecks,
		deriveInputs,
		countsWrites,
		writeOrder,
		subscriptionReads,
		publishOrder,
		selectionWrites,
		outputsSelected,
		correlations,
		submitRequestTimes,
		completionReads,
		definitionReads,
		selection: () => storedSelection,
		amendSelection,
		run,
	};
}

describe("initExtractEmailLinksHandler", () => {
	const preferred: ReadlistDefinitionData = {
		slug: WORK,
		label: "Work",
		createdAt: new Date(NOW),
		filing: { mode: "smart", purpose: "Keep articles about compilers", revision: 1, effectiveAt: new Date(NOW) },
	};
	const compiler = { ordinal: "0000", url: "https://a.test/compiler", anchorText: "Building a compiler" };

	it("matches an article from an inbox with no explicit route against saved preferences", async () => {
		const harness = makeHarness({
			derivedHtml: '<a href="https://a.test/compiler">Building a compiler</a>',
			readlistDefinitions: [preferred],
		});
		expect(await harness.run(eventBody())).toEqual({ batchItemFailures: [] });
		expect(harness.triaged).toMatchObject([{ readlist: WORK, links: [compiler] }]);
	});

	it("a paid reader's manual readlist and readlist with no filing mode are not selected", async () => {
		const harness = makeHarness({
			derivedHtml: '<a href="https://a.test/compiler">Building a compiler</a>',
			readlistDefinitions: [
				preferred,
				{ slug: ReadlistSlugSchema.parse("science"), label: "Science", createdAt: new Date(NOW), filing: { mode: "manual" } },
				{ slug: ReadlistSlugSchema.parse("travel"), label: "Travel", createdAt: new Date(NOW) },
			],
		});
		expect(await harness.run(eventBody())).toEqual({ batchItemFailures: [] });
		expect(harness.triaged).toMatchObject([{ readlist: WORK, links: [compiler] }]);
		expect(harness.triaged).toHaveLength(1);
		expect((await harness.linkStore.findLinksMeta({ userId: USER, receivedAtMessageId: RAM }))?.selectedReadlists).toEqual([
			{ readlist: WORK, label: "Work", qualification: "preferences" },
		]);
	});

	it("saves the issue from a Gmail sender delivering the issue itself without reading its links for a Smart Readlist", async () => {
		const harness = makeHarness({
			derivedHtml: '<a href="https://a.test/compiler">Building a compiler</a>',
			readlistDefinitions: [preferred],
		});
		expect(await harness.run(eventBody({
			routing: { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "issue" },
		}))).toEqual({ batchItemFailures: [] });
		expect(harness.triaged).toEqual([]);
		expect(harness.issues).toMatchObject([{ readlists: [] }]);
		expect(harness.submitted).toEqual([]);
		expect((await harness.linkStore.findLinksMeta({ userId: USER, receivedAtMessageId: RAM }))?.selectedReadlists).toBeUndefined();
	});

	it("reads the links of a Gmail sender delivering both for a Smart Readlist", async () => {
		const harness = makeHarness({
			derivedHtml: '<a href="https://a.test/compiler">Building a compiler</a>',
			readlistDefinitions: [preferred],
		});
		expect(await harness.run(eventBody({
			routing: { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "both" },
		}))).toEqual({ batchItemFailures: [] });
		expect(harness.triaged).toMatchObject([{ readlist: WORK, links: [compiler] }]);
		expect(harness.issues).toHaveLength(1);
		expect((await harness.linkStore.findLinksMeta({ userId: USER, receivedAtMessageId: RAM }))?.selectedReadlists).toEqual([
			{ readlist: WORK, label: "Work", qualification: "preferences" },
		]);
	});

	it("deduplicates explicit routes and sends only eligible Gmail-import articles to every preferred readlist", async () => {
		const science = ReadlistSlugSchema.parse("science");
		const harness = makeHarness({
			derivedHtml: '<a href="https://a.test/compiler">Building a compiler</a> <a href="https://a.test/ad">An ad</a>',
			inboxAddress: makeInboxAddress({ readlist: WORK }),
			readlistDefinitions: [preferred, {
				slug: science,
				label: "Science",
				createdAt: new Date(NOW),
				filing: { mode: "smart", purpose: "New research", revision: 1, effectiveAt: new Date(NOW) },
			}],
			triageEmailLinks: async () => ({
				status: "triaged",
				categories: new Map([[formatEmailLinkOrdinal(0), "article"], [formatEmailLinkOrdinal(1), "ad"]]),
			}),
		});
		const address = "in-3f9a2c@read.place";
		const routing: EmailReceivedDetail["routing"] = { kind: "gmail", destinationAddresses: [address, address], deliveryMode: "links" };
		await harness.run(eventBody({ origin: "gmail-import", routing }));
		expect(harness.submitted).toMatchObject([{ url: compiler.url }]);
		expect(harness.triaged).toMatchObject([{ readlist: WORK, links: [compiler] }, { readlist: science, links: [compiler] }]);
		expect((await harness.linkStore.findLinksMeta({ userId: USER, receivedAtMessageId: RAM }))?.selectedReadlists).toEqual([
			{ readlist: WORK, label: "Work", qualification: "route-and-preferences" },
			{ readlist: science, label: "Science", qualification: "preferences" },
		]);
	});

	it("resumes at link 301 and preserves the issue and the first batch's decisions", async () => {
		const lastUrl = "https://example.test/compiler";
		const earlier = Array.from({ length: 300 }, (_, index) => `https://example.test/post-${index}`);
		const savedOutputs = new Set([ISSUE_OUTPUT_KEY]);
		const harness = makeHarness({
			derivedHtml: [...earlier, earlier[0], lastUrl].join(" "),
			readlistDefinitions: [preferred],
			savedOutputs,
		});
		const routing: EmailReceivedDetail["routing"] = { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "issue" };
		const key = { userId: USER, receivedAtMessageId: RAM };
		await harness.linkStore.putLinksMeta({
			...key,
			meta: { truncated: false, extractionFailed: false, selectedReadlists: [{ readlist: WORK, label: "Work", qualification: "preferences" }] },
		});
		expect(await harness.run(eventBody({ routing }))).toEqual({ batchItemFailures: [] });
		expect(harness.published).toHaveLength(300);
		expect(harness.selection()?.truncated).toBe(true);
		await harness.linkStore.putReadlistOutcome({ ...key, outcome: { readlist: WORK, readlistLabel: "Work", decision: "filtered", fit: [] } });
		await harness.amendSelection({ ...key, change: { kind: "match", batch: emailMatchBatch(WORK, 0), outputs: [] } });
		const continuation = harness.continuations[0];
		expect(continuation.startIndex).toBe(300);
		const recovery = JSON.stringify({ recovery: true, detail: continuation });
		expect(await harness.run(recovery)).toEqual({ batchItemFailures: [{ itemIdentifier: "rec-1" }] });
		expect(await harness.run(recovery, 301)).toEqual({ batchItemFailures: [] });
		const resume = JSON.stringify({ detail: harness.resumed[0] });
		expect(await harness.run(resume, 301)).toEqual({ batchItemFailures: [] });
		expect(await harness.run(resume, 301)).toEqual({ batchItemFailures: [] });
		expect(await harness.run(recovery, 301)).toEqual({ batchItemFailures: [] });
		expect(harness.resumed).toHaveLength(1);
		expect(harness.published).toHaveLength(301);
		expect(harness.published.at(-1)).toEqual({ ordinal: "0300", url: lastUrl });
		expect(harness.triaged.at(-1)).toMatchObject({ startIndex: 300, links: [{ ordinal: "0300", url: lastUrl }] });
		expect(harness.issues).toHaveLength(0);
		expect((await harness.linkStore.listLinksByEmail(key)).meta).toMatchObject({
			truncated: false, eligibleArticleCount: 301, readlistOutcomes: [{ readlist: WORK }],
		});
		expect(harness.selection()?.truncated).toBe(false);
		expect(isEmailSavedToAll({ selection: harness.selection(), savedOutputs })).toBe(false);
		const matchedSaves: { url: string; provenance: SaveProvenance }[] = [];
		const deliverMatches = initDeliverIssueMatches({
			findCompletion: async () => ({ selection: harness.selection(), savedOutputs, origins: [] }),
			amendSelection: harness.amendSelection,
			getEmail: async () => makeEmail(),
			getLink: harness.linkStore.getLink,
			publishEvent: async () => {},
			saveInboxLink: async (submitted) => {
				matchedSaves.push({ url: submitted.url, provenance: submitted.provenance });
				savedOutputs.add(linkOutputKey(formatEmailLinkOrdinal(300)));
			},
		});
		const outcome = {
			readlist: WORK, readlistLabel: "Work", decision: "filtered" as const, startIndex: 300,
			fit: [{ ordinal: formatEmailLinkOrdinal(300), verdict: "keep" as const, reason: "Matches saved preferences" }],
		};
		await deliverMatches({ ...key, outcome: { ...outcome, readlist: ReadlistSlugSchema.parse("another-list") } });
		await deliverMatches({ ...key, outcome });
		await deliverMatches({ ...key, outcome });
		expect(matchedSaves).toEqual([{ url: lastUrl, provenance: DIGEST_PROVENANCE }]);
		expect(isEmailSavedToAll({ selection: harness.selection(), savedOutputs })).toBe(true);
	});

	it("retains a partially recovered email and retries dispatch from the same position", async () => {
		const savedOutputs = new Set<EmailOutputKey>();
		const options = {
			derivedHtml: "https://example.test/first https://example.test/second https://example.test/third",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
			savedOutputs,
			failCustomPublish: true,
		};
		const harness = makeHarness(options);
		const routing: EmailReceivedDetail["routing"] = { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "links" };
		const initial = eventBody({ routing });
		expect((await harness.run(initial, 1))?.batchItemFailures).toHaveLength(1);
		savedOutputs.add(linkOutputKey(formatEmailLinkOrdinal(0)));
		options.failCustomPublish = false;
		await harness.run(initial, 2);
		expect(harness.continuations.map(({ startIndex }) => startIndex)).toEqual([1]);
		const next = harness.continuations[0];
		await harness.run(JSON.stringify({ detail: { ...next, startIndex: 8 } }), 10);
		await harness.run(JSON.stringify({ detail: next }), 1);
		expect(harness.continuations.map(({ startIndex }) => startIndex)).toEqual([1, 1]);
		await harness.run(JSON.stringify({ detail: next }), 2);
		expect(harness.continuations.map(({ startIndex }) => startIndex)).toEqual([1, 1, 2]);
		expect(harness.selection()?.truncated).toBe(true);
		expect(harness.published.at(-1)?.ordinal).toBe("0001");
		expect(harness.correlations.filter(({ outputKey }) => outputKey === "link#0000")).toHaveLength(1);
		await harness.run(initial, 3);
		expect(harness.published.at(-1)?.ordinal).toBe("0001");
		await harness.run(JSON.stringify({ detail: harness.continuations[2] }), 3);
		expect(harness.selection()?.truncated).toBe(false);
		expect(harness.published.at(-1)?.ordinal).toBe("0002");
	});

	it("sends every kept link to the save pipeline so it lands in the reader's unread queue", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toHaveLength(0);
		expect(harness.submitRequestTimes).toEqual([RECEIVED_AT, RECEIVED_AT]);
		expect(harness.submitted).toEqual([
			{
				userId: USER,
				url: "https://a.test/x",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
			{
				userId: USER,
				url: "https://b.test/y",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
		]);
	});

	it("announces the reader's first inbox save once, right after the first submit", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
		});

		await harness.run(eventBody());

		expect(harness.publishOrder).toEqual([
			"submit",
			"first-notice",
			"preview",
			"submit",
			"preview",
		]);
		expect(harness.firstInboxNotices).toEqual([
			{
				userId: USER,
				receivedAtMessageId: RAM,
				inboxAddress: "in-3f9a2c@read.place",
				deliveryMode: "links",
			},
		]);
	});

	it("asks no triage and crawls no preview for a free account, recording each candidate skipped for a paid plan and holding its saves", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			subscription: {
				userId: USER,
				provider: "stripe",
				status: "trialing",
				trialEndsAt: "2026-06-24T09:30:00.000Z",
				createdAt: RECEIVED_AT,
				updatedAt: RECEIVED_AT,
			},
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toHaveLength(0);
		expect(harness.triageCalls).toEqual([]);
		expect(harness.published).toEqual([]);
		expect(harness.submitted).toEqual([]);
		expect(harness.countsWrites).toEqual([
			{ kept: 0, skipped: 2, truncated: false },
		]);
		expect(harness.heldNotices).toEqual([
			{
				userId: USER,
				receivedAtMessageId: RAM,
				inboxAddress: "in-3f9a2c@read.place",
			},
		]);
		expect(harness.firstInboxNotices).toEqual([]);
		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((link) => [link.status, link.skipReason])).toEqual([
			["skipped", "paid-plan"],
			["skipped", "paid-plan"],
		]);
	});

	it("tells the reader once even when a single email holds many links", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y https://c.test/z",
			subscription: {
				userId: USER,
				provider: "stripe",
				status: "cancelled",
				createdAt: RECEIVED_AT,
				updatedAt: RECEIVED_AT,
			},
		});

		await harness.run(eventBody());

		expect(harness.heldNotices).toEqual([
			{
				userId: USER,
				receivedAtMessageId: RAM,
				inboxAddress: "in-3f9a2c@read.place",
			},
		]);
	});

	it("raises the held notice for a free account and publishes no preview", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			subscription: {
				userId: USER,
				provider: "stripe",
				status: "cancelled",
				createdAt: RECEIVED_AT,
				updatedAt: RECEIVED_AT,
			},
		});

		await harness.run(eventBody());

		expect(harness.publishOrder).toEqual(["notice"]);
	});

	it("stays silent for a reader who can save", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x" });

		await harness.run(eventBody());

		expect(harness.heldNotices).toEqual([]);
	});

	it("submits for a reader whose trial is still running", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			subscription: {
				userId: USER,
				provider: "stripe",
				status: "trialing",
				trialEndsAt: "2026-06-24T11:00:00.000Z",
				createdAt: RECEIVED_AT,
				updatedAt: RECEIVED_AT,
			},
		});

		await harness.run(eventBody());

		expect(harness.triageCalls).toHaveLength(1);
		expect(harness.published.map((p) => p.url)).toEqual(["https://a.test/x"]);
		expect(harness.submitted).toEqual([
			{
				userId: USER,
				url: "https://a.test/x",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
		]);
	});

	it("never reads the subscription for a backfill run, which submits nothing by design", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x" });

		await harness.run(eventBody({ origin: "backfill" }));

		expect(harness.subscriptionReads).toEqual([]);
		expect(harness.submitted).toEqual([]);
		expect(harness.firstInboxNotices).toEqual([]);
		expect(harness.published.map((p) => p.url)).toEqual(["https://a.test/x"]);
	});

	it("sends a Gmail import's kept links to the save pipeline like forwarded mail", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x" });

		await harness.run(eventBody({ origin: "gmail-import" }));

		expect(harness.subscriptionReads).toEqual([USER]);
		expect(harness.submitted).toEqual([
			{
				userId: USER,
				url: "https://a.test/x",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
		]);
		expect(harness.published.map((p) => p.url)).toEqual(["https://a.test/x"]);
	});

	it("keeps a preview for an unsaveable link but never submits it — the save pipeline would reject it", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://localhost/private",
		});

		await harness.run(eventBody());

		expect(harness.published.map((p) => p.url)).toEqual([
			"https://a.test/x",
			"https://localhost/private",
		]);
		expect(harness.submitted).toEqual([
			{
				userId: USER,
				url: "https://a.test/x",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
		]);
	});

	it("submits the ordinary link of an email that also holds a private item identity, and only it", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef",
		});

		await harness.run(eventBody());

		expect(harness.submitted.map((s) => s.url)).toEqual(["https://a.test/x"]);
	});

	it("stores and crawls the link byte-exact, utm tags included — the crawl input must not be rewritten", async () => {
		const harness = makeHarness({
			derivedHtml: "https://link.mail.test/ss/c/token?utm_source=nl",
		});

		await harness.run(eventBody());

		// Extraction cannot tell a plain link from an opaque wrapper that signs its
		// own query, so cleaning is deferred to the card, which acts only once the
		// crawl has resolved the real destination.
		expect(harness.published.map((p) => p.url)).toEqual([
			"https://link.mail.test/ss/c/token?utm_source=nl",
		]);
		expect(harness.submitted).toEqual([
			{
				userId: USER,
				url: "https://link.mail.test/ss/c/token?utm_source=nl",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
		]);
	});

	it("never submits unrouted audit mail's links to anyone's queue", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			getEmail: async () =>
				makeEmail({ userId: UserIdSchema.parse("__unrouted__") }),
		});

		await harness.run(eventBody({ userId: "__unrouted__" }));

		expect(harness.published.map((p) => p.url)).toEqual(["https://a.test/x"]);
		expect(harness.submitted).toEqual([]);
		expect(harness.firstInboxNotices).toEqual([]);
	});

	it("re-extracts previews for a backfill replay without submitting anything to the queue", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
		});

		await harness.run(eventBody({ origin: "backfill" }));

		expect(harness.published.map((p) => p.url)).toEqual([
			"https://a.test/x",
			"https://b.test/y",
		]);
		expect(harness.submitted).toEqual([]);
	});

	it("submits nothing when every link is skipped by classification", async () => {
		const harness = makeHarness({
			derivedHtml: "https://news.test/unsubscribe?u=1",
			parseEmail: async () =>
				parsedOk("<p>bye</p>", ["https://news.test/unsubscribe?u=1"]),
		});

		await harness.run(eventBody());

		expect(harness.submitted).toEqual([]);
		expect(harness.firstInboxNotices).toEqual([]);
	});

	it("writes one pending row per link and fans out a crawl command for each", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y https://c.test/z",
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toHaveLength(0);
		const { links, meta } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => [l.ordinal, l.url, l.status])).toEqual([
			["0000", "https://a.test/x", "pending"],
			["0001", "https://b.test/y", "pending"],
			["0002", "https://c.test/z", "pending"],
		]);
		// Meta is always written once extraction finishes (the "extraction ran"
		// barrier the detail view polls against).
		expect(meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [], eligibleArticleCount: 3, savesHeld: false, readlistOutcomes: [] });
		expect(harness.published).toEqual([
			{ ordinal: "0000", url: "https://a.test/x" },
			{ ordinal: "0001", url: "https://b.test/y" },
			{ ordinal: "0002", url: "https://c.test/z" },
		]);
		expect(harness.countsWrites).toEqual([
			{ kept: 3, skipped: 0, truncated: false },
		]);
		expect(harness.writeOrder).toEqual(["counts", "meta"]);
		expect(harness.continuations).toHaveLength(0);
		// Extraction must derive with NO remote-image rehost map: CDN image URLs
		// in its body would be extracted as phantom article links, and building
		// the map would re-download every image on every run.
		expect(harness.deriveInputs).toEqual([{ rehostedRemoteImages: {} }]);
	});

	it("writes a List-Unsubscribe match as a terminal skipped row and does not fan it out", async () => {
		const harness = makeHarness({
			parseEmail: async () =>
				parsedOk("<p>body</p>", ["https://news.example.com/unsub"]),
			derivedHtml:
				"https://a.test/x https://news.example.com/unsub?token=send-1",
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toHaveLength(0);
		const { links, meta } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(
			links.map((l) => [l.ordinal, l.url, l.status, l.skipReason]),
		).toEqual([
			["0000", "https://a.test/x", "pending", undefined],
			[
				"0001",
				"https://news.example.com/unsub?token=send-1",
				"skipped",
				"list-unsubscribe",
			],
		]);
		expect(meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [], eligibleArticleCount: 1, savesHeld: false, readlistOutcomes: [] });
		expect(harness.published).toEqual([
			{ ordinal: "0000", url: "https://a.test/x" },
		]);
		expect(harness.countsWrites).toEqual([
			{ kept: 1, skipped: 1, truncated: false },
		]);
	});

	it("caps the fan-out, writes a truncated meta item, and raises one alert", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y https://c.test/z",
			maxLinks: 2,
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toHaveLength(0);
		const { links, meta } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links).toHaveLength(2);
		expect(meta).toMatchObject({ truncated: true, extractionFailed: false, selectedReadlists: [], eligibleArticleCount: 2, savesHeld: false, extractionWindow: { start: 0, end: 2 }, dispatchedThrough: 2, readlistOutcomes: [] });
		expect(harness.published).toHaveLength(2);
		expect(harness.continuations).toMatchObject([{ startIndex: 2 }]);
		expect(harness.countsWrites).toEqual([
			{ kept: 2, skipped: 0, truncated: true },
		]);
	});

	it("skips an email that is not in the received state", async () => {
		const harness = makeHarness({
			getEmail: async () =>
				makeEmail({ status: "unparsed", bodyS3Key: undefined }),
			derivedHtml: "https://a.test/x",
		});

		await harness.run(eventBody());

		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links).toHaveLength(0);
		expect(harness.published).toHaveLength(0);
	});

	it("skips when the email row is not yet visible", async () => {
		const harness = makeHarness({
			getEmail: async () => undefined,
			derivedHtml: "https://a.test/x",
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toHaveLength(0);
		expect(harness.published).toHaveLength(0);
	});

	it("retries when the raw .eml is not yet readable", async () => {
		const harness = makeHarness({ readRawEmail: async () => undefined });

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: "rec-1" }]);
	});

	it("acks (no rows) when the raw no longer parses", async () => {
		const harness = makeHarness({
			parseEmail: async () => ({ ok: false, reason: "unparseable" }),
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toHaveLength(0);
		expect(harness.published).toHaveLength(0);
	});

	it("fails the record for a malformed event envelope", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x" });

		const result = await harness.run(
			JSON.stringify({ detail: { wrong: "shape" } }),
		);

		assert(result);
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: "rec-1" }]);
	});

	it("fails the record when a dependency throws, so SQS redelivers it", async () => {
		const harness = makeHarness({
			getEmail: async () => {
				throw new Error("dynamo down");
			},
		});

		const result = await harness.run(eventBody());

		assert(result);
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: "rec-1" }]);
		expect(harness.published).toHaveLength(0);
	});

	it("decodes entity-encoded hrefs before storing, classifying, and publishing", async () => {
		const harness = makeHarness({
			parseEmail: async () =>
				parsedOk("<p>body</p>", ["https://news.example.com/unsub&go"]),
			derivedHtml:
				'<a href="https://a.test/x?a=1&amp;b=2">A</a> <a href="https://news.example.com/unsub&amp;go">Unsub</a>',
		});

		await harness.run(eventBody());

		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => [l.url, l.status])).toEqual([
			["https://a.test/x?a=1&b=2", "pending"],
			["https://news.example.com/unsub&go", "skipped"],
		]);
		expect(harness.published).toEqual([
			{ ordinal: "0000", url: "https://a.test/x?a=1&b=2" },
		]);
	});

	it("skips links the triage marks as noise, ad, menu, or subscription", async () => {
		const verdicts = new Map<string, EmailLinkTriageCategory>([
			["0000", "article"],
			["0001", "noise"],
			["0002", "ad"],
			["0003", "menu"],
			["0004", "subscription"],
		]);
		const harness = makeHarness({
			triageEmailLinks: async (input) => ({
				status: "triaged",
				categories: new Map(
					input.links.flatMap((link) => {
						const category = verdicts.get(link.ordinal);
						return category === undefined
							? []
							: [[link.ordinal, category] as const];
					}),
				),
			}),
			derivedHtml:
				"https://a.test/1 https://a.test/2 https://a.test/3 https://a.test/4 https://a.test/5 https://a.test/6",
		});

		await harness.run(eventBody());

		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => [l.ordinal, l.status, l.skipReason])).toEqual([
			["0000", "pending", undefined],
			["0001", "skipped", "llm-noise"],
			["0002", "skipped", "llm-ad"],
			["0003", "skipped", "llm-menu"],
			["0004", "skipped", "llm-subscription"],
			["0005", "pending", undefined],
		]);
		expect(harness.published).toEqual([
			{ ordinal: "0000", url: "https://a.test/1" },
			{ ordinal: "0005", url: "https://a.test/6" },
		]);
		expect(harness.countsWrites).toEqual([
			{ kept: 2, skipped: 4, truncated: false },
		]);
	});

	it("crawls every remaining link when the triage is unavailable", async () => {
		const harness = makeHarness({
			triageEmailLinks: async () => ({ status: "unavailable" }),
			derivedHtml: "https://a.test/x https://b.test/y",
		});

		await harness.run(eventBody());

		const { links, meta } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => l.status)).toEqual(["pending", "pending"]);
		expect(meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [], eligibleArticleCount: 2, savesHeld: false, readlistOutcomes: [] });
		expect(harness.published).toHaveLength(2);
	});

	it("does not invoke the triage when every link is excluded by rules", async () => {
		const harness = makeHarness({
			parseEmail: async () =>
				parsedOk("<p>body</p>", ["https://news.example.com/unsub"]),
			derivedHtml: "https://news.example.com/unsub?token=send-1",
		});

		await harness.run(eventBody());

		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => l.status)).toEqual(["skipped"]);
		expect(harness.triageCalls).toHaveLength(0);
	});

	it("sends each link's anchor text with the email context to the triage", async () => {
		const harness = makeHarness({
			derivedHtml:
				'<a href="https://a.test/essay?x=1&amp;y=2">Read the essay</a>',
		});

		await harness.run(eventBody());

		expect(harness.triageCalls).toEqual([
			{
				userId: USER,
				receivedAtMessageId: RAM,
				subject: "Digest",
				from: "news@example.com",
				links: [
					{
						ordinal: "0000",
						url: "https://a.test/essay?x=1&y=2",
						anchorText: "Read the essay",
					},
				],
			},
		]);
	});

	it("does not re-publish a link whose row a previous delivery terminally skipped", async () => {
		let deliveries = 0;
		const harness = makeHarness({
			triageEmailLinks: async (input) => {
				deliveries += 1;
				const category =
					deliveries === 1 ? ("subscription" as const) : ("article" as const);
				return {
					status: "triaged",
					categories: new Map(
						input.links.map((link) => [link.ordinal, category]),
					),
				};
			},
			derivedHtml: "https://a.test/x",
		});

		await harness.run(eventBody());
		await harness.run(eventBody());

		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => [l.status, l.skipReason])).toEqual([
			["skipped", "llm-subscription"],
		]);
		expect(harness.published).toEqual([]);
		expect(harness.submitted).toEqual([]);
		expect(harness.countsWrites).toEqual([
			{ kept: 0, skipped: 1, truncated: false },
			{ kept: 0, skipped: 1, truncated: false },
		]);
	});

	it("re-publishes the preview of a still-pending row when a later delivery would skip it", async () => {
		let deliveries = 0;
		const harness = makeHarness({
			triageEmailLinks: async (input) => {
				deliveries += 1;
				const category =
					deliveries === 1 ? ("article" as const) : ("subscription" as const);
				return {
					status: "triaged",
					categories: new Map(
						input.links.map((link) => [link.ordinal, category]),
					),
				};
			},
			derivedHtml: "https://a.test/x",
		});

		await harness.run(eventBody());
		await harness.run(eventBody());

		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => l.status)).toEqual(["pending"]);
		expect(harness.countsWrites).toEqual([
			{ kept: 1, skipped: 0, truncated: false },
			{ kept: 1, skipped: 0, truncated: false },
		]);
		expect(harness.published).toEqual([
			{ ordinal: "0000", url: "https://a.test/x" },
			{ ordinal: "0000", url: "https://a.test/x" },
		]);
	});

	it("writes zero counts and the meta barrier for an email with no links", async () => {
		const harness = makeHarness({ derivedHtml: "" });

		await harness.run(eventBody());

		const { links, meta } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links).toEqual([]);
		expect(meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [], eligibleArticleCount: 0, savesHeld: false, readlistOutcomes: [] });
		expect(harness.countsWrites).toEqual([
			{ kept: 0, skipped: 0, truncated: false },
		]);
	});

	it("keeps a skipped link terminal and unpublished across re-delivery", async () => {
		const harness = makeHarness({
			parseEmail: async () =>
				parsedOk("<p>body</p>", ["https://news.example.com/unsub"]),
			derivedHtml: "https://a.test/x https://news.example.com/unsub",
		});

		await harness.run(eventBody());
		await harness.run(eventBody());

		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((l) => [l.status, l.skipReason])).toEqual([
			["pending", undefined],
			["skipped", "list-unsubscribe"],
		]);
		expect(harness.published).toEqual([
			{ ordinal: "0000", url: "https://a.test/x" },
			{ ordinal: "0000", url: "https://a.test/x" },
		]);
		expect(harness.countsWrites).toEqual([
			{ kept: 1, skipped: 1, truncated: false },
			{ kept: 1, skipped: 1, truncated: false },
		]);
	});

	it("is idempotent under re-delivery: no duplicate rows, re-publishes the fan-out", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
		});

		await harness.run(eventBody());
		await harness.run(eventBody());

		const { links, meta } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links).toHaveLength(2);
		// Meta is an idempotent overwrite — re-delivery leaves a single barrier row.
		expect(meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [], eligibleArticleCount: 2, savesHeld: false, readlistOutcomes: [] });
		expect(harness.published).toHaveLength(4);
		// Still-pending rows re-submit too.
		expect(harness.submitted).toEqual([
			{
				userId: USER,
				url: "https://a.test/x",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
			{
				userId: USER,
				url: "https://b.test/y",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
			{
				userId: USER,
				url: "https://a.test/x",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
			{
				userId: USER,
				url: "https://b.test/y",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
		]);
	});

	describe("an inbox routed to a readlist", () => {
		const routedInbox = makeInboxAddress({ readlist: WORK });

		it("saves every article link to All and hands them to the readlist's filter", async () => {
			const harness = makeHarness({
				derivedHtml:
					'<a href="https://a.test/x">Ship small PRs</a> <a href="https://b.test/y">Our spring sale</a>',
				inboxAddress: routedInbox,
			});

			const result = await harness.run(eventBody());

			assert(result);
			expect(result.batchItemFailures).toHaveLength(0);
			expect(harness.submitted).toEqual([
				{
					userId: USER,
					url: "https://a.test/x",
					provenance: DIGEST_PROVENANCE,
					saveTrigger: "automatic",
					readlist: DEFAULT_READLIST_SLUG,
				},
				{
					userId: USER,
					url: "https://b.test/y",
					provenance: DIGEST_PROVENANCE,
					saveTrigger: "automatic",
					readlist: DEFAULT_READLIST_SLUG,
				},
			]);
			expect(harness.triaged).toEqual([
				{
					scope: "email",
					userId: USER,
					receivedAtMessageId: RAM,
					readlist: WORK,
					senderEmail: "news@example.com",
					delivery: DIGEST_DELIVERY,
					subject: "Digest",
					links: [
						{
							ordinal: "0000",
							url: "https://a.test/x",
							anchorText: "Ship small PRs",
						},
						{
							ordinal: "0001",
							url: "https://b.test/y",
							anchorText: "Our spring sale",
						},
					],
				},
			]);
		});

		it("submits and previews each link, announces the first save once, then announces the triage", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x https://b.test/y",
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());

			expect(harness.publishOrder).toEqual([
				"submit",
				"first-notice",
				"preview",
				"submit",
				"preview",
				"triaged",
			]);
			expect(harness.firstInboxNotices).toEqual([
				{
					userId: USER,
					receivedAtMessageId: RAM,
					inboxAddress: "in-3f9a2c@read.place",
					deliveryMode: "links",
				},
			]);
		});

		it("snapshots the readlist and its eligible articles on the barrier, written last", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());

			const { meta } = await harness.linkStore.listLinksByEmail({
				userId: USER,
				receivedAtMessageId: RAM,
			});
			expect(meta).toEqual({
				truncated: false,
				extractionFailed: false,
				selectedReadlists: [{ readlist: WORK, label: "Work" }],
				eligibleArticleCount: 1,
				savesHeld: false,
				readlistOutcomes: [],
			});
			expect(harness.writeOrder).toEqual(["counts", "meta"]);
		});

		it("announces the triage only after the barrier is written", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: routedInbox,
				failMeta: true,
			});

			const result = await harness.run(eventBody());

			assert(result);
			expect(result.batchItemFailures).toEqual([{ itemIdentifier: "rec-1" }]);
			expect(harness.triaged).toEqual([]);
		});

		it("labels a routed readlist that was since deleted", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: makeInboxAddress({ readlist: ReadlistSlugSchema.parse("e5f6a7b8") }),
			});

			await harness.run(eventBody());

			const { meta } = await harness.linkStore.listLinksByEmail({
				userId: USER,
				receivedAtMessageId: RAM,
			});
			expect(meta?.selectedReadlists).toEqual([
				{ readlist: ReadlistSlugSchema.parse("e5f6a7b8"), label: "Deleted readlist" },
			]);
		});

		it("stores each link's anchor text on its row, clipped", async () => {
			const harness = makeHarness({
				derivedHtml: `<a href="https://a.test/x">${"word ".repeat(40)}</a>`,
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());

			const { links } = await harness.linkStore.listLinksByEmail({
				userId: USER,
				receivedAtMessageId: RAM,
			});
			expect(links.map((link) => link.anchorText)).toEqual(["word ".repeat(24)]);
		});

		it("sends no anchor text when the newsletter gave the link none", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());

			expect(harness.triaged[0]?.links).toEqual([
				{ ordinal: "0000", url: "https://a.test/x", anchorText: "" },
			]);
		});

		it("clips each link's anchor text so a link-heavy email fits one event", async () => {
			const harness = makeHarness({
				derivedHtml: `<a href="https://a.test/x">${"word ".repeat(40)}</a>`,
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());

			expect(harness.triaged[0]?.links[0]?.anchorText).toBe("word ".repeat(24));
		});

		it("leaves out links the triage skipped and links the save pipeline would reject", async () => {
			const harness = makeHarness({
				triageEmailLinks: async (input) => ({
					status: "triaged",
					categories: new Map(
						input.links.map(
							(link) =>
								[
									link.ordinal,
									link.ordinal === "0001" ? "ad" : "article",
								] as const,
						),
					),
				}),
				derivedHtml:
					"https://a.test/x https://b.test/sale https://localhost/private",
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());

			expect(harness.triaged[0]?.links.map((link) => link.url)).toEqual([
				"https://a.test/x",
			]);
			expect(harness.published.map((p) => p.url)).toEqual([
				"https://a.test/x",
				"https://localhost/private",
			]);
		});

		it("still asks the readlist to decide when no link is eligible, so the email ends on a decided line", async () => {
			const harness = makeHarness({
				derivedHtml: "https://localhost/private",
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());

			expect(harness.triaged).toEqual([
				{
					scope: "email",
					userId: USER,
					receivedAtMessageId: RAM,
					readlist: WORK,
					senderEmail: "news@example.com",
					delivery: DIGEST_DELIVERY,
					subject: "Digest",
					links: [],
				},
			]);
			expect(harness.submitted).toEqual([]);
			expect(harness.firstInboxNotices).toEqual([]);
			const { meta } = await harness.linkStore.listLinksByEmail({
				userId: USER,
				receivedAtMessageId: RAM,
			});
			expect(meta?.selectedReadlists).toEqual([{ readlist: WORK, label: "Work" }]);
			expect(meta?.eligibleArticleCount).toBe(0);
		});

		it("re-sends the same links when a redelivery finds their previews already crawled", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x https://b.test/y",
				inboxAddress: routedInbox,
			});
			await harness.run(eventBody());
			for (const ordinal of ["0000", "0001"]) {
				await harness.linkStore.setLinkOutcome({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: EmailLinkOrdinalSchema.parse(ordinal),
					outcome: { status: "failed", failureReason: "timeout", resolvedUrl: undefined },
				});
			}

			await harness.run(eventBody());

			expect(
				harness.triaged.map((event) => event.links.map((link) => link.ordinal)),
			).toEqual([
				["0000", "0001"],
				["0000", "0001"],
			]);
			expect(harness.published).toHaveLength(2);
		});

		it("never re-sends a link a previous delivery's triage skipped", async () => {
			let delivery = 0;
			const harness = makeHarness({
				triageEmailLinks: async (input) => {
					delivery += 1;
					return {
						status: "triaged",
						categories: new Map(
							input.links.map(
								(link) =>
									[
										link.ordinal,
										delivery === 1 && link.ordinal === "0001"
											? "menu"
											: "article",
									] as const,
							),
						),
					};
				},
				derivedHtml: "https://a.test/x https://b.test/y",
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody());
			await harness.run(eventBody());

			expect(
				harness.triaged.map((event) => event.links.map((link) => link.ordinal)),
			).toEqual([["0000"], ["0000"]]);
		});

		it("holds every save for a free account and names the readlist it would have filled", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: routedInbox,
				subscription: FREE_SUBSCRIPTION,
			});

			await harness.run(eventBody());

			expect(harness.addressReads).toEqual(["in-3f9a2c@read.place"]);
			expect(harness.triaged).toEqual([]);
			expect(harness.heldNotices).toHaveLength(1);
			const { meta } = await harness.linkStore.listLinksByEmail({
				userId: USER,
				receivedAtMessageId: RAM,
			});
			expect(meta).toEqual({
				truncated: false,
				extractionFailed: false,
				selectedReadlists: [{ readlist: WORK, label: "Work" }],
				eligibleArticleCount: 0,
				savesHeld: true,
				readlistOutcomes: [],
			});
		});

		it("never reads the routing for a backfill replay", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: routedInbox,
			});

			await harness.run(eventBody({ origin: "backfill" }));

			expect(harness.addressReads).toEqual([]);
			expect(harness.triaged).toEqual([]);
			expect(harness.submitted).toEqual([]);
		});

		it("saves to All when the address was handed to a deleted account after the mail arrived", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: makeInboxAddress({
					userId: UserIdSchema.parse("deleted-account"),
					readlist: WORK,
				}),
			});

			await harness.run(eventBody());

			expect(harness.triaged).toEqual([]);
			expect(harness.submitted).toEqual([
				{
					userId: USER,
					url: "https://a.test/x",
					provenance: DIGEST_PROVENANCE,
					saveTrigger: "automatic",
					readlist: DEFAULT_READLIST_SLUG,
				},
			]);
		});

		it("saves to All when the address is routed to All itself", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }),
			});

			await harness.run(eventBody());

			expect(harness.addressReads).toEqual(["in-3f9a2c@read.place"]);
			expect(harness.triaged).toEqual([]);
			expect(harness.submitted).toEqual([
				{
					userId: USER,
					url: "https://a.test/x",
					provenance: DIGEST_PROVENANCE,
					saveTrigger: "automatic",
					readlist: DEFAULT_READLIST_SLUG,
				},
			]);
			const { meta } = await harness.linkStore.listLinksByEmail({
				userId: USER,
				receivedAtMessageId: RAM,
			});
			expect(meta).toEqual({
				truncated: false,
				extractionFailed: false,
				selectedReadlists: [],
				eligibleArticleCount: 1,
				savesHeld: false,
				readlistOutcomes: [],
			});
		});

		it("fails the record when the inbox address has vanished, so SQS redelivers it", async () => {
			const harness = makeHarness({
				derivedHtml: "https://a.test/x",
				findInboxAddress: async () => undefined,
			});

			const result = await harness.run(eventBody());

			assert(result);
			expect(result.batchItemFailures).toEqual([{ itemIdentifier: "rec-1" }]);
			expect(harness.triaged).toEqual([]);
		});
	});
});

describe("an inbox routed to a readlist", () => {
	const routedInbox = makeInboxAddress({ readlist: WORK });

	it("saves only the links of each email, never the email itself", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			inboxAddress: routedInbox,
			readlistDefinitions: [{ slug: WORK, label: "Work", createdAt: new Date(NOW) }],
		});

		await harness.run(eventBody());

		expect(harness.issues).toEqual([]);
		expect(harness.submitted.map(({ url }) => url)).toEqual(["https://a.test/x", "https://b.test/y"]);
		expect(harness.triaged.map(({ readlist, links }) => ({ readlist, count: links.length }))).toEqual([
			{ readlist: WORK, count: 2 },
		]);
	});

	it("saves only the links when the routed readlist's definition is gone", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			inboxAddress: routedInbox,
			readlistDefinitions: [],
		});

		await harness.run(eventBody());

		expect(harness.issues).toEqual([]);
		expect(harness.submitted.map(({ url }) => url)).toEqual(["https://a.test/x"]);
		const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(meta?.selectedReadlists).toEqual([{ readlist: WORK, label: "Deleted readlist" }]);
	});
});

describe("a Gmail newsletter whose reader keeps the issue", () => {
	const issueRouting = (deliveryMode: "issue" | "both"): EmailReceivedDetail["routing"] => ({
		kind: "gmail",
		destinationAddresses: ["work-abc123@read.place"],
		deliveryMode,
	});

	it("saves the issue itself, filed into its mapped readlists, instead of any of its links", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
		});

		const result = await harness.run(eventBody({ routing: issueRouting("issue") }, NOW));

		expect(result).toEqual({ batchItemFailures: [] });
		expect(harness.issues).toEqual([
			{
				requestedAt: NOW,
				userId: USER,
				saveAttemptId: expect.any(String),
				receivedAtMessageId: RAM,
				subject: "Digest",
				senderEmail: "news@example.com",
				delivery: DIGEST_DELIVERY,
				senderName: "Example News",
				issueUrl: "https://readplace.com/inbox/2026-06-24T09%3A00%3A00.000Z%23%3Cm%40x%3E",
				readlists: [WORK],
			},
		]);
		expect([harness.submitted, harness.triaged]).toEqual([[], []]);
	});

	it("still previews the issue's links for saving by hand, and asks no readlist to choose among them", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
		});

		await harness.run(eventBody({ routing: issueRouting("issue") }));

		expect(harness.publishOrder).toEqual(["preview", "preview", "issue"]);
		const { links, meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(links.map(({ url, status }) => ({ url, status }))).toEqual([
			{ url: "https://a.test/x", status: "pending" },
			{ url: "https://b.test/y", status: "pending" },
		]);
		expect(meta).toEqual({
			truncated: false,
			extractionFailed: false,
			issueSave: { readlists: [{ readlist: WORK, label: "Work" }], held: false },
		});
	});

	it("saves both the issue and its articles when the reader asked for both", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
		});

		await harness.run(eventBody({ routing: issueRouting("both") }));

		expect(harness.publishOrder).toEqual(["preview", "issue", "submit", "triaged"]);
		expect(harness.correlations).toEqual([
			{ kind: "issue", outputKey: "issue" },
			{ kind: "submit", outputKey: "link#0000", url: "https://a.test/x" },
		]);
		expect(harness.submitted).toEqual([
			{ userId: USER, url: "https://a.test/x", provenance: DIGEST_PROVENANCE, saveTrigger: "automatic", readlist: DEFAULT_READLIST_SLUG },
		]);
		expect(harness.triaged.map(({ readlist }) => readlist)).toEqual([WORK]);
	});

	it("records where the issue went beside the article snapshot when the reader asked for both", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
		});

		await harness.run(eventBody({ routing: issueRouting("both") }));

		const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(meta).toEqual({
			truncated: false,
			extractionFailed: false,
			selectedReadlists: [{ readlist: WORK, label: "Work" }],
			eligibleArticleCount: 1,
			savesHeld: false,
			readlistOutcomes: [],
			issueSave: { readlists: [{ readlist: WORK, label: "Work" }], held: false },
		});
	});

	it("records that the issue was held for a free account", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
			subscription: FREE_SUBSCRIPTION,
		});

		await harness.run(eventBody({ routing: issueRouting("issue") }));

		expect(harness.issues).toEqual([]);
		const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(meta).toEqual({
			truncated: false,
			extractionFailed: false,
			issueSave: { readlists: [{ readlist: WORK, label: "Work" }], held: true },
		});
	});

	it("keeps the first record of where the issue went when the event is redelivered", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
		});

		await harness.run(eventBody({ routing: issueRouting("issue") }));
		const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		await harness.run(eventBody({ routing: issueRouting("issue") }));

		expect((await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta).toEqual(meta);
	});

	it("holds the issue for a free account and tells them once", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			subscription: FREE_SUBSCRIPTION,
		});

		await harness.run(eventBody({ routing: issueRouting("both") }));

		expect(harness.issues).toEqual([]);
		expect(harness.heldNotices).toEqual([
			{ userId: USER, receivedAtMessageId: RAM, inboxAddress: "in-3f9a2c@read.place" },
		]);
	});

	it("saves no issue for mail a backfill replays", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x" });

		await harness.run(eventBody({ origin: "backfill", routing: issueRouting("issue") }));

		expect([harness.issues, harness.heldNotices, harness.firstInboxNotices]).toEqual([[], [], []]);
		const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(meta).toEqual({ truncated: false, extractionFailed: false });
	});
});

describe("a custom email whose reader chose what to save", () => {
	const customEmail = (deliveryMode: "issue" | "links" | "both"): EmailReceivedDetail["routing"] => ({
		kind: "inbox",
		deliveryMode,
	});
	const firstNotice = (deliveryMode: "issue" | "links" | "both") => ({
		userId: USER,
		receivedAtMessageId: RAM,
		inboxAddress: "in-3f9a2c@read.place",
		deliveryMode,
	});

	it.each<{
		deliveryMode: "issue" | "links" | "both";
		publishOrder: string[];
		saved: string[];
	}>([
		{
			deliveryMode: "issue",
			publishOrder: ["preview", "preview", "issue", "first-notice"],
			saved: ["issue"],
		},
		{
			deliveryMode: "links",
			publishOrder: ["submit", "first-notice", "preview", "submit", "preview"],
			saved: ["link#0000", "link#0001"],
		},
		{
			deliveryMode: "both",
			publishOrder: ["preview", "preview", "issue", "submit", "submit", "first-notice"],
			saved: ["issue", "link#0000", "link#0001"],
		},
	])("saves what $deliveryMode names and announces the first save once", async ({ deliveryMode, publishOrder, saved }) => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y" });

		const result = await harness.run(eventBody({ routing: customEmail(deliveryMode) }));

		expect(result).toEqual({ batchItemFailures: [] });
		expect(harness.publishOrder).toEqual(publishOrder);
		expect(harness.correlations.map(({ outputKey }) => outputKey)).toEqual(saved);
		expect(harness.firstInboxNotices).toEqual([firstNotice(deliveryMode)]);
	});

	it("files the issue into the readlist its custom email is routed to, with the address it was sent to", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			inboxAddress: makeInboxAddress({ readlist: WORK }),
		});

		await harness.run(eventBody({ routing: customEmail("issue") }));

		expect(harness.issues.map(({ readlists, subject, delivery }) => ({ readlists, subject, delivery }))).toEqual([
			{ readlists: [WORK], subject: "Digest", delivery: DIGEST_DELIVERY },
		]);
		const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(meta).toEqual({
			truncated: false,
			extractionFailed: false,
			issueSave: { readlists: [{ readlist: WORK, label: "Work" }], held: false },
		});
	});

	it("saves an issue that links to nothing", async () => {
		const harness = makeHarness({ derivedHtml: "<p>An essay with no links.</p>" });

		await harness.run(eventBody({ routing: customEmail("issue") }));

		expect(harness.publishOrder).toEqual(["issue", "first-notice"]);
	});

	it("saves an issue delivered twice under the same output key, and skips it once it reached All", async () => {
		const delivered = makeHarness({ derivedHtml: "https://a.test/x" });
		await delivered.run(eventBody({ routing: customEmail("issue") }));
		await delivered.run(eventBody({ routing: customEmail("issue") }));
		const saved = makeHarness({ derivedHtml: "https://a.test/x", savedOutputs: new Set([ISSUE_OUTPUT_KEY]) });
		await saved.run(eventBody({ routing: customEmail("issue") }));

		expect(delivered.correlations).toEqual([
			{ kind: "issue", outputKey: "issue" },
			{ kind: "issue", outputKey: "issue" },
		]);
		expect(saved.issues).toEqual([]);
	});

	it.each(["issue", "both"] as const)("holds %s for a free account and tells them once", async (deliveryMode) => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			subscription: FREE_SUBSCRIPTION,
		});

		await harness.run(eventBody({ routing: customEmail(deliveryMode) }));

		expect([harness.issues, harness.submitted, harness.firstInboxNotices]).toEqual([[], [], []]);
		expect(harness.heldNotices).toEqual([
			{ userId: USER, receivedAtMessageId: RAM, inboxAddress: "in-3f9a2c@read.place" },
		]);
	});

	it("saves the links of an email queued before custom emails had a choice", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x" });

		const result = await harness.run(
			JSON.stringify({
				detail: {
					userId: USER,
					receivedAtMessageId: RAM,
					recipientAddress: "in-3f9a2c@read.place",
					origin: "receive",
					routing: { kind: "inbox" },
				},
			}),
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(harness.publishOrder).toEqual(["submit", "first-notice", "preview"]);
		expect(harness.firstInboxNotices).toEqual([firstNotice("links")]);
	});
});

describe("Gmail destination snapshots", () => {
	it("publishes no custom outcomes when metadata fails and extraction reaches its dead-letter queue", async () => {
		const harness = makeHarness({ derivedHtml: "https://example.com/article", inboxAddress: makeInboxAddress({ readlist: WORK }), failMeta: true });
		const body = eventBody({ routing: { kind: "gmail", destinationAddresses: ["work-abc123@read.place"], deliveryMode: "links" } });
		for (let attempt = 0; attempt < 3; attempt += 1) {
			expect(await harness.run(body)).toEqual({ batchItemFailures: [{ itemIdentifier: "rec-1" }] });
		}
		const dlq = initExtractEmailLinksDlqHandler({ markLinksExtractionFailed: harness.linkStore.markLinksExtractionFailed, logger: noopLogger });
		await dlq(buildSqsEvent([{ messageId: "extraction-dlq", body }]), buildLambdaContext(), () => {});
		expect(harness.triaged).toEqual([]);
		expect(harness.submitted).toHaveLength(3);
		const { links, meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(links.map(({ status }) => status)).toEqual(["pending"]);
		expect(meta?.extractionFailed).toBe(true);
	});

	it("preserves the Gmail snapshot and All article after custom publication fails, extraction reaches its dead-letter queue, and a rejection arrives", async () => {
		const harness = makeHarness({ derivedHtml: "https://example.com/article", inboxAddress: makeInboxAddress({ readlist: WORK }), failCustomPublish: true });
		const body = eventBody({ routing: { kind: "gmail", destinationAddresses: ["work-abc123@read.place"], deliveryMode: "links" } });
		expect(await harness.run(body)).toEqual({ batchItemFailures: [{ itemIdentifier: "rec-1" }] });
		const dlq = initExtractEmailLinksDlqHandler({ markLinksExtractionFailed: harness.linkStore.markLinksExtractionFailed, logger: noopLogger });
		await dlq(buildSqsEvent([{ messageId: "extraction-dlq", body }]), buildLambdaContext(), () => {});
		const recorder = initRecordEmailLinksFilteredHandler({ deliverIssueMatches: async () => {}, putReadlistOutcome: harness.linkStore.putReadlistOutcome, mergeReadlistOutcomeFit: harness.linkStore.mergeReadlistOutcomeFit, listLinksByEmail: harness.linkStore.listLinksByEmail, logger: noopLogger });
		const rejection = { scope: "email", userId: USER, receivedAtMessageId: RAM, readlist: WORK, readlistLabel: "Work", decision: "filtered", fit: [{ ordinal: "0000", verdict: "drop", reason: "Outside the list topic" }] };
		expect(await recorder(buildSqsEvent([{ messageId: "late-rejection", body: JSON.stringify({ "detail-type": EmailLinksFilteredEvent.detailType, detail: rejection }) }]), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
		const { links, meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(links.map(({ status }) => status)).toEqual(["pending"]);
		expect(meta?.selectedReadlists).toEqual([{ readlist: WORK, label: "Work" }]);
		expect(meta?.readlistOutcomes?.[0]?.fit).toEqual(rejection.fit);
		expect(meta?.extractionFailed).toBe(false);
	});

	it("saves eligible articles to All from the frozen selection and filters each distinct custom list", async () => {
		const second = ReadlistSlugSchema.parse("science");
		const workAddress = InboxAddressSchema.parse("work-abc123@read.place");
		const secondAddress = InboxAddressSchema.parse("science-def456@read.place");
		const harness = makeHarness({
			derivedHtml: "https://example.com/article",
			findInboxAddress: async (address) =>
				makeInboxAddress({
					address,
					readlist: address === workAddress ? WORK : second,
				}),
		});
		await harness.run(
			eventBody({
				routing: {
					kind: "gmail",
					destinationAddresses: [workAddress, secondAddress, workAddress],
					deliveryMode: "links",
				},
			}),
		);
		expect(harness.submitted).toEqual([
			{
				userId: USER,
				url: "https://example.com/article",
				provenance: DIGEST_PROVENANCE,
				saveTrigger: "automatic",
				readlist: DEFAULT_READLIST_SLUG,
			},
		]);
		expect(harness.publishOrder).toEqual([
			"preview",
			"submit",
			"triaged",
			"triaged",
		]);
		expect(harness.triaged.map(({ readlist }) => readlist)).toEqual([
			WORK,
			second,
		]);
		const { meta } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(meta?.selectedReadlists).toEqual([
			{ readlist: WORK, label: "Work" },
			{ readlist: second, label: "Science" },
		]);
	});

	it("keeps Gmail All saves held and publishes no custom filters for a free account", async () => {
		const harness = makeHarness({
			derivedHtml: "https://example.com/article",
			subscription: FREE_SUBSCRIPTION,
		});
		await harness.run(
			eventBody({
				routing: {
					kind: "gmail",
					destinationAddresses: ["work-abc123@read.place"],
					deliveryMode: "links",
				},
			}),
		);
		expect(harness.submitted).toEqual([]);
		expect(harness.triaged).toEqual([]);
		expect(harness.heldNotices).toEqual([
			{
				userId: USER,
				receivedAtMessageId: RAM,
				inboxAddress: "in-3f9a2c@read.place",
			},
		]);
	});
});

it("snapshots a retired custom list without exposing its internal slug", async () => {
	const readlist = ReadlistSlugSchema.parse("retired");
	const harness = makeHarness({
		derivedHtml: "https://example.com/article",
		inboxAddress: makeInboxAddress({ readlist }),
	});
	await harness.run(
		eventBody({
			routing: {
				kind: "gmail",
				destinationAddresses: ["old-abc123@read.place"],
				deliveryMode: "links",
			},
		}),
	);
	expect(
		(
			await harness.linkStore.listLinksByEmail({
				userId: USER,
				receivedAtMessageId: RAM,
			})
		).meta?.selectedReadlists,
	).toEqual([{ readlist, label: "Deleted readlist" }]);
});

it("snapshots every Gmail selection and settles empty custom inputs without sending a first-save notice", async () => {
	const harness = makeHarness({ derivedHtml: "https://example.com/unsubscribe", inboxAddress: makeInboxAddress({ readlist: WORK }) });
	await harness.run(eventBody({ routing: { kind: "gmail", destinationAddresses: ["work-abc123@read.place"], deliveryMode: "links" } }));
	expect(harness.triaged.map(({ readlist, links }) => ({ readlist, links }))).toEqual([{ readlist: WORK, links: [] }]);
	expect(harness.firstInboxNotices).toEqual([]);
	const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
	expect(meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [{ readlist: WORK, label: "Work" }], eligibleArticleCount: 0, savesHeld: false, readlistOutcomes: [] });
	await harness.run(eventBody({ routing: { kind: "gmail", destinationAddresses: ["work-abc123@read.place"], deliveryMode: "links" } }));
	expect((await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta).toEqual(meta);
});

it("captures Gmail custom selections for a free account while holding both All and custom saves", async () => {
	const harness = makeHarness({ derivedHtml: "https://example.com/article", inboxAddress: makeInboxAddress({ readlist: WORK }), subscription: FREE_SUBSCRIPTION });
	await harness.run(eventBody({ routing: { kind: "gmail", destinationAddresses: ["work-abc123@read.place"], deliveryMode: "links" } }));
	expect(harness.triaged).toEqual([]);
	expect(harness.submitted).toEqual([]);
	expect((await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [{ readlist: WORK, label: "Work" }], eligibleArticleCount: 0, savesHeld: true, readlistOutcomes: [] });
});

it("counts eligible articles for Gmail All-only mappings without custom filtering", async () => {
	const harness = makeHarness({ derivedHtml: "https://example.com/article", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }) });
	await harness.run(eventBody({ routing: { kind: "gmail", destinationAddresses: ["all-abc123@read.place"], deliveryMode: "links" } }));
	expect(harness.submitted.map(({ readlist }) => readlist)).toEqual([DEFAULT_READLIST_SLUG]);
	expect(harness.triaged).toEqual([]);
	expect((await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [], eligibleArticleCount: 1, savesHeld: false, readlistOutcomes: [] });
});

it("never announces a first inbox save for mail forwarded from Gmail", async () => {
	const harness = makeHarness({ derivedHtml: "https://example.com/article", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }) });
	await harness.run(eventBody({ routing: { kind: "gmail", destinationAddresses: ["all-abc123@read.place"], deliveryMode: "links" } }));
	expect(harness.submitted.map(({ readlist }) => readlist)).toEqual([DEFAULT_READLIST_SLUG]);
	expect(harness.firstInboxNotices).toEqual([]);
});

it("keeps the full custom snapshot when a retry changes triage from noise to article", async () => {
	let category: EmailLinkTriageCategory = "noise";
	const harness = makeHarness({ derivedHtml: "https://example.com/article", inboxAddress: makeInboxAddress({ readlist: WORK }), triageEmailLinks: async ({ links }) => ({ status: "triaged", categories: new Map(links.map(({ ordinal }) => [ordinal, category])) }) });
	const body = eventBody({ routing: { kind: "gmail", destinationAddresses: ["work-abc123@read.place"], deliveryMode: "links" } });
	await harness.run(body);
	category = "article";
	await harness.run(body);
	expect(harness.triaged.map(({ readlist, links }) => ({ readlist, links }))).toEqual([{ readlist: WORK, links: [] }, { readlist: WORK, links: [] }]);
	expect((await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta?.selectedReadlists).toEqual([{ readlist: WORK, label: "Work" }]);
	expect(harness.firstInboxNotices).toEqual([]);
});

it("preserves a Gmail article's first eligibility when custom publication retries after triage changes to noise", async () => {
	let category: EmailLinkTriageCategory = "article";
	const harness = makeHarness({ derivedHtml: "https://example.com/article", inboxAddress: makeInboxAddress({ readlist: WORK }), failCustomPublish: true, triageEmailLinks: async ({ links }) => ({ status: "triaged", categories: new Map(links.map(({ ordinal }) => [ordinal, category])) }) });
	const body = eventBody({ routing: { kind: "gmail", destinationAddresses: ["work-abc123@read.place"], deliveryMode: "links" } });
	expect(await harness.run(body)).toEqual({ batchItemFailures: [{ itemIdentifier: "rec-1" }] });
	await harness.linkStore.setLinkOutcome({ userId: USER, receivedAtMessageId: RAM, ordinal: EmailLinkOrdinalSchema.parse("0000"), outcome: { status: "failed", failureReason: "Preview unavailable", resolvedUrl: undefined } });
	category = "noise";
	expect(await harness.run(body)).toEqual({ batchItemFailures: [{ itemIdentifier: "rec-1" }] });
	expect(harness.triaged.map(({ links }) => links.map(({ ordinal }) => ordinal))).toEqual([["0000"], ["0000"]]);
	expect(harness.correlations).toEqual([
		{ kind: "submit", outputKey: "link#0000", url: "https://example.com/article" },
		{ kind: "submit", outputKey: "link#0000", url: "https://example.com/article" },
	]);
	expect(harness.selectionWrites).toHaveLength(1);
	expect(harness.firstInboxNotices).toEqual([]);
	const { links, meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
	expect(links[0]?.status).toBe("failed");
	expect(meta?.eligibleArticleCount).toBe(1);
	expect(meta?.selectedReadlists).toEqual([{ readlist: WORK, label: "Work" }]);
});

const gmailLinks: EmailReceivedDetail["routing"] = { kind: "gmail", destinationAddresses: ["all-abc123@read.place"], deliveryMode: "links" };

describe("frozen All selection for Gmail-mapped mail", () => {

	it("selects every eligible link, dispatches each with its output key, then announces the selection", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }) });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.selectionWrites.map(({ outputs, truncated }) => ({ outputs, truncated }))).toEqual([{ outputs: ["link#0000", "link#0001"], truncated: false }]);
		expect(harness.correlations.map(({ outputKey }) => outputKey)).toEqual(["link#0000", "link#0001"]);
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 2 }]);
	});

	it("announces a successful extraction that found nothing eligible as zero outputs", async () => {
		const harness = makeHarness({ derivedHtml: "no links here", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }) });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.selectionWrites.map(({ outputs }) => outputs)).toEqual([[]]);
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 0 }]);
	});

	it("replays a frozen selection without asking triage again", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x https://b.test/y",
			inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }),
			frozenSelection: { outputs: [linkOutputKey(formatEmailLinkOrdinal(1))], truncated: false, selectedAt: NOW },
		});
		await harness.linkStore.putLink({
			userId: USER, receivedAtMessageId: RAM, ordinal: formatEmailLinkOrdinal(0), url: "https://a.test/x", status: "pending",
			resolvedUrl: undefined, title: undefined, excerpt: undefined, siteName: undefined, imageUrl: undefined, failureReason: undefined, skipReason: undefined, anchorText: undefined,
		});
		await harness.linkStore.putLink({
			userId: USER, receivedAtMessageId: RAM, ordinal: formatEmailLinkOrdinal(1), url: "https://b.test/y", status: "crawled",
			resolvedUrl: undefined, title: "Y", excerpt: undefined, siteName: undefined, imageUrl: undefined, failureReason: undefined, skipReason: undefined, anchorText: undefined,
		});

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.triageCalls).toEqual([]);
		expect(harness.selectionWrites).toEqual([]);
		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0001", url: "https://b.test/y" }]);
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 1 }]);
	});

	it("records truncated processing in the selection so it never completes", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", maxLinks: 1, inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }) });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.selectionWrites.map(({ truncated }) => truncated)).toEqual([true]);
	});

	it("tracks nothing while a free account's saves are held", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x", subscription: FREE_SUBSCRIPTION, inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }) });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.selectionWrites).toEqual([]);
		expect(harness.outputsSelected).toEqual([]);
		expect(harness.correlations).toEqual([]);
	});

	it("freezes no selection for mail sent straight to an inbox address", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x" });

		await harness.run(eventBody());

		expect(harness.selectionWrites).toEqual([]);
		expect(harness.outputsSelected).toEqual([]);
		expect(harness.submitted).toHaveLength(1);
		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0000", url: "https://a.test/x" }]);
	});
});

describe("direct social links in forwarded mail", () => {
	const LINKEDIN_FEED = "https://www.linkedin.com/feed/update/activity-1";
	const X_POST = "https://x.com/someone/status/1";
	const ARTICLE = "https://blog.example.com/a-substantive-article";
	const WRAPPED_HEADLINE = "https://link.mail.example.com/c/opaque-token";
	const NEWSLETTER = [LINKEDIN_FEED, ARTICLE, X_POST, WRAPPED_HEADLINE].join(" ");

	const storedRows = async (harness: ReturnType<typeof makeHarness>) => {
		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		return links.map((link) => [link.ordinal, link.url, link.status, link.skipReason]);
	};

	const SOCIAL_SKIPPED_ROWS = [
		["0000", LINKEDIN_FEED, "skipped", "social-host"],
		["0001", ARTICLE, "pending", undefined],
		["0002", X_POST, "skipped", "social-host"],
		["0003", WRAPPED_HEADLINE, "pending", undefined],
	];

	it("stores them skipped and sends only the newsletter's other links downstream", async () => {
		const harness = makeHarness({ derivedHtml: NEWSLETTER });

		await harness.run(eventBody());

		expect(await storedRows(harness)).toEqual(SOCIAL_SKIPPED_ROWS);
		expect(harness.published.map((p) => p.url)).toEqual([ARTICLE, WRAPPED_HEADLINE]);
		expect(harness.submitted.map((s) => s.url)).toEqual([ARTICLE, WRAPPED_HEADLINE]);
		expect(harness.triageCalls.map((call) => call.links.map((l) => l.url))).toEqual([
			[ARTICLE, WRAPPED_HEADLINE],
		]);
		expect(harness.countsWrites).toEqual([{ kept: 2, skipped: 2, truncated: false }]);
	});

	it("leaves them out of what a routed readlist is asked to decide", async () => {
		const harness = makeHarness({
			derivedHtml: NEWSLETTER,
			inboxAddress: makeInboxAddress({ readlist: WORK }),
		});

		await harness.run(eventBody());

		expect(harness.triaged.map((event) => event.links.map((l) => l.url))).toEqual([
			[ARTICLE, WRAPPED_HEADLINE],
		]);
	});

	it("skips them without asking the triage when nothing else is left to judge", async () => {
		const harness = makeHarness({ derivedHtml: `${LINKEDIN_FEED} ${X_POST}` });

		await harness.run(eventBody());

		expect(harness.triageCalls).toEqual([]);
		expect(harness.published).toEqual([]);
		expect(harness.submitted).toEqual([]);
		expect(harness.countsWrites).toEqual([{ kept: 0, skipped: 2, truncated: false }]);
	});

	it("still skips them while the other links fail open on an unavailable triage", async () => {
		const harness = makeHarness({
			derivedHtml: NEWSLETTER,
			triageEmailLinks: async () => ({ status: "unavailable" }),
		});

		await harness.run(eventBody());

		expect(await storedRows(harness)).toEqual(SOCIAL_SKIPPED_ROWS);
		expect(harness.published.map((p) => p.url)).toEqual([ARTICLE, WRAPPED_HEADLINE]);
	});

	it("skips them for a free account, whose other links go unchecked and unsaved", async () => {
		const harness = makeHarness({
			derivedHtml: NEWSLETTER,
			subscription: FREE_SUBSCRIPTION,
		});

		await harness.run(eventBody());

		expect(await storedRows(harness)).toEqual([
			["0000", LINKEDIN_FEED, "skipped", "social-host"],
			["0001", ARTICLE, "skipped", "paid-plan"],
			["0002", X_POST, "skipped", "social-host"],
			["0003", WRAPPED_HEADLINE, "skipped", "paid-plan"],
		]);
		expect(harness.published).toEqual([]);
		expect(harness.submitted).toEqual([]);
	});

	it.each<{
		scope: string;
		origin: EmailReceivedDetail["origin"];
		routing: EmailReceivedDetail["routing"];
	}>([
		{
			scope: "a Gmail import",
			origin: "gmail-import",
			routing: { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "links" },
		},
		{
			scope: "mail received through a Gmail mapping",
			origin: "receive",
			routing: { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "links" },
		},
		{ scope: "a backfill replay", origin: "backfill", routing: { kind: "inbox", deliveryMode: "links" } },
	])("keeps crawling them for $scope", async ({ origin, routing }) => {
		const harness = makeHarness({ derivedHtml: `${LINKEDIN_FEED} ${ARTICLE}` });

		await harness.run(eventBody({ origin, routing }));

		expect(harness.published.map((p) => p.url)).toEqual([LINKEDIN_FEED, ARTICLE]);
		const { links } = await harness.linkStore.listLinksByEmail({
			userId: USER,
			receivedAtMessageId: RAM,
		});
		expect(links.map((link) => link.skipReason)).toEqual([undefined, undefined]);
	});

	it("keeps crawling them for unrouted audit mail", async () => {
		const harness = makeHarness({
			derivedHtml: LINKEDIN_FEED,
			getEmail: async () => makeEmail({ userId: UserIdSchema.parse("__unrouted__") }),
		});

		await harness.run(eventBody({ userId: "__unrouted__" }));

		expect(harness.published.map((p) => p.url)).toEqual([LINKEDIN_FEED]);
	});

	it("never publishes them across a re-delivery, while a pending article keeps its retry", async () => {
		const harness = makeHarness({
			derivedHtml: `${X_POST} ${ARTICLE}`,
			failMeta: true,
		});

		const interrupted = await harness.run(eventBody());
		const redelivered = await harness.run(eventBody());

		assert(interrupted);
		assert(redelivered);
		expect(interrupted.batchItemFailures).toEqual([{ itemIdentifier: "rec-1" }]);
		expect(redelivered.batchItemFailures).toEqual([{ itemIdentifier: "rec-1" }]);
		expect(harness.published.map((p) => p.url)).toEqual([ARTICLE, ARTICLE]);
		expect(harness.submitted.map((s) => s.url)).toEqual([ARTICLE, ARTICLE]);
		expect(await storedRows(harness)).toEqual([
			["0000", X_POST, "skipped", "social-host"],
			["0001", ARTICLE, "pending", undefined],
		]);
	});

	it("does not rewrite a row an earlier delivery already crawled", async () => {
		const harness = makeHarness({ derivedHtml: X_POST });
		await harness.linkStore.putLink({
			userId: USER,
			receivedAtMessageId: RAM,
			ordinal: EmailLinkOrdinalSchema.parse("0000"),
			url: X_POST,
			resolvedUrl: undefined,
			status: "crawled",
			title: "An old post",
			excerpt: undefined,
			siteName: undefined,
			imageUrl: undefined,
			failureReason: undefined,
			skipReason: undefined,
			anchorText: undefined,
		});

		await harness.run(eventBody());

		expect(await storedRows(harness)).toEqual([["0000", X_POST, "crawled", undefined]]);
		expect(harness.published).toEqual([]);
		expect(harness.countsWrites).toEqual([{ kept: 1, skipped: 0, truncated: false }]);
	});

	it("takes the cap before skipping them, so a skip never pulls a later link into the first N", async () => {
		const harness = makeHarness({
			derivedHtml: `${X_POST} ${ARTICLE} ${WRAPPED_HEADLINE}`,
			maxLinks: 2,
		});

		await harness.run(eventBody());

		expect(await storedRows(harness)).toEqual([
			["0000", X_POST, "skipped", "social-host"],
			["0001", ARTICLE, "pending", undefined],
		]);
		expect(harness.published.map((p) => p.url)).toEqual([ARTICLE]);
		expect(harness.countsWrites).toEqual([{ kept: 1, skipped: 1, truncated: true }]);
	});
});

describe("repeated and social profile links in a whole forwarded email", () => {
	const TOKEN = "0123456789abcdef0123456789abcdef01234567";
	const TRACKING = `e=${TOKEN}&amp;utm_source=org&amp;utm_medium=email&amp;utm_campaign=update`;
	const decoded = (href: string) => href.replaceAll("&amp;", "&");
	const pageHref = (n: number) => `https://www.org.example/written_submissions?${TRACKING}&amp;n=${n}`;
	const redirectHref = (u: string, n: number) => `https://www.org.example/r?u=${u}&amp;${TRACKING}&amp;n=${n}`;
	const forwardedBody = (content: string) =>
		deriveSanitizedBody({
			html: `<div><p>---------- Forwarded message ---------<br>From: Org &lt;news@org.example&gt;</p>${content}</div>`,
			inlineImages: [],
			rehostedRemoteImages: {},
		});
	const rowsOf = async (harness: ReturnType<typeof makeHarness>) => {
		const { links } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		return links.map((link) => [link.ordinal, link.url, link.status, link.skipReason, link.anchorText]);
	};

	const REPEATS = [
		`<a href="${pageHref(1)}"><img src="cid:banner" alt="Banner"></a>`,
		`<a href="${pageHref(2)}">Make a submission</a>`,
		`<a href="${redirectHref("first", 8)}">Watch the hearing</a>`,
		`<a href="${pageHref(3)}">Read more</a>`,
		`<a href="${redirectHref("second", 9)}">Read the bill</a>`,
	].join(" ");
	const REPEAT_ROWS = [
		["0000", decoded(pageHref(1)), "pending", undefined, "Make a submission"],
		["0001", decoded(pageHref(2)), "skipped", "repeated-link", "Make a submission"],
		["0002", decoded(redirectHref("first", 8)), "pending", undefined, "Watch the hearing"],
		["0003", decoded(pageHref(3)), "skipped", "repeated-link", "Make a submission"],
		["0004", decoded(redirectHref("second", 9)), "pending", undefined, "Read the bill"],
	];
	const DISTINCT_PAGES = [decoded(pageHref(1)), decoded(redirectHref("first", 8)), decoded(redirectHref("second", 9))];

	it("saves a page linked several times once, under the first text any of its links shows", async () => {
		const harness = makeHarness({ derivedHtml: forwardedBody(REPEATS) });

		await harness.run(eventBody());

		expect(await rowsOf(harness)).toEqual(REPEAT_ROWS);
		expect(harness.submitted.map((s) => s.url)).toEqual(DISTINCT_PAGES);
		expect(harness.published.map((p) => p.url)).toEqual(DISTINCT_PAGES);
		expect(harness.triageCalls.map((call) => call.links.map((l) => [l.url, l.anchorText]))).toEqual([[
			[DISTINCT_PAGES[0], "Make a submission"],
			[DISTINCT_PAGES[1], "Watch the hearing"],
			[DISTINCT_PAGES[2], "Read the bill"],
		]]);
		expect(harness.countsWrites).toEqual([{ kept: 3, skipped: 2, truncated: false }]);
	});

	it("keeps the repeats skipped across a re-delivery", async () => {
		const harness = makeHarness({ derivedHtml: forwardedBody(REPEATS), failMeta: true });

		await harness.run(eventBody());
		await harness.run(eventBody());

		expect(await rowsOf(harness)).toEqual(REPEAT_ROWS);
		expect(harness.submitted.map((s) => s.url)).toEqual([...DISTINCT_PAGES, ...DISTINCT_PAGES]);
	});

	it("recognises in a continuation the repeat of a link from an earlier window", async () => {
		const harness = makeHarness({ derivedHtml: forwardedBody(REPEATS) });

		await harness.run(eventBody(), 1);
		const [next] = harness.continuations;
		assert(next);
		await harness.run(JSON.stringify({ detail: next }), 5);

		expect(await rowsOf(harness)).toEqual(REPEAT_ROWS);
		expect(harness.submitted.map((s) => s.url)).toEqual(DISTINCT_PAGES);
	});

	it("keeps every numbered link of a Gmail import", async () => {
		const harness = makeHarness({ derivedHtml: forwardedBody(REPEATS) });

		await harness.run(eventBody({
			origin: "gmail-import",
			routing: { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "links" },
		}));

		expect(harness.published).toHaveLength(5);
	});

	const ARTICLE = "https://blog.example.com/a-substantive-article";
	const CREDITED_STORY = "https://news.example.com/story?ref=https%3A%2F%2Fwww.facebook.com%2Fbrand";
	const TIKTOK_ICON = "https://brand.cmail19.com/t/j-l-abc-def-j/";
	const STORY_IMAGE = "https://brand.cmail19.com/t/j-l-abc-def-t/";
	const UNSUBSCRIBE_ICON = "https://brand.cmail19.com/t/j-u-abc-def-y/";
	const PROFILES = [
		`<a href="${ARTICLE}">A substantive article</a>`,
		`<a href="https://www.instagram.com/brand/">Instagram</a>`,
		`<a href="${CREDITED_STORY}">The full story</a>`,
		`<a href="${TIKTOK_ICON}"><img src="cid:0a1b2c.png" alt=""></a>`,
		`<a href="${STORY_IMAGE}"><img src="cid:3d4e5f.png" alt="The story"></a>`,
		`<a href="${UNSUBSCRIBE_ICON}"><img src="cid:6a7b8c.png" alt=""></a>`,
	].join(" ");
	const profileNewsletter = (opts: Parameters<typeof makeHarness>[0] = {}) =>
		makeHarness({
			derivedHtml: forwardedBody(PROFILES),
			parseEmail: async () => parsedOk("", [UNSUBSCRIBE_ICON]),
			socialProfileRedirects: [TIKTOK_ICON],
			...opts,
		});
	const PROFILE_ROWS = [
		["0000", ARTICLE, "pending", undefined, "A substantive article"],
		["0001", "https://www.instagram.com/brand/", "skipped", "social-host", "Instagram"],
		["0002", CREDITED_STORY, "pending", undefined, "The full story"],
		["0003", TIKTOK_ICON, "skipped", "social-host", ""],
		["0004", STORY_IMAGE, "pending", undefined, ""],
		["0005", UNSUBSCRIBE_ICON, "skipped", "list-unsubscribe", ""],
	];

	it("skips direct and image-only profile links and saves an article whose address credits a profile", async () => {
		const harness = profileNewsletter();

		await harness.run(eventBody());

		expect(harness.redirectChecks).toEqual([{ urls: [TIKTOK_ICON, STORY_IMAGE], listUnsubscribeUrls: [UNSUBSCRIBE_ICON] }]);
		expect(await rowsOf(harness)).toEqual(PROFILE_ROWS);
		expect(harness.submitted.map((s) => s.url)).toEqual([ARTICLE, CREDITED_STORY, STORY_IMAGE]);
		expect(harness.published.map((p) => p.url)).toEqual([ARTICLE, CREDITED_STORY, STORY_IMAGE]);
	});

	it("checks no redirect again for links an earlier delivery already stored", async () => {
		const harness = profileNewsletter({ failMeta: true });

		await harness.run(eventBody());
		await harness.run(eventBody());

		expect(harness.redirectChecks).toHaveLength(1);
		expect(await rowsOf(harness)).toEqual(PROFILE_ROWS);
		expect(harness.submitted.map((s) => s.url)).toEqual([ARTICLE, CREDITED_STORY, STORY_IMAGE, ARTICLE, CREDITED_STORY, STORY_IMAGE]);
	});

	it("checks in a continuation only the image links of its own window", async () => {
		const harness = profileNewsletter();

		await harness.run(eventBody(), 4);
		const [next] = harness.continuations;
		assert(next);
		await harness.run(JSON.stringify({ detail: next }), 6);

		expect(harness.redirectChecks.map(({ urls }) => urls)).toEqual([[TIKTOK_ICON], [STORY_IMAGE]]);
		expect(await rowsOf(harness)).toEqual(PROFILE_ROWS);
	});

	it("still checks image links while the triage is unavailable", async () => {
		const harness = profileNewsletter({ triageEmailLinks: async () => ({ status: "unavailable" }) });

		await harness.run(eventBody());

		expect(await rowsOf(harness)).toEqual(PROFILE_ROWS);
	});

	it("checks no redirect for a link the triage already skipped", async () => {
		const harness = profileNewsletter({
			triageEmailLinks: async ({ links }) => ({
				status: "triaged",
				categories: new Map(links.map((link) => [link.ordinal, link.url === ARTICLE ? "article" : "noise"])),
			}),
		});

		await harness.run(eventBody());

		expect(harness.redirectChecks).toEqual([]);
		expect(harness.submitted.map((s) => s.url)).toEqual([ARTICLE]);
	});

	it("checks no redirect for a link that cannot be saved", async () => {
		const harness = makeHarness({ derivedHtml: forwardedBody('<a href="https://localhost/private"><img alt=""></a>') });

		await harness.run(eventBody());

		expect(harness.redirectChecks).toEqual([]);
	});

	it("checks no redirect while a free account's saves are held", async () => {
		const harness = profileNewsletter({ subscription: FREE_SUBSCRIPTION });

		await harness.run(eventBody());

		expect(harness.redirectChecks).toEqual([]);
		expect((await rowsOf(harness)).at(3)).toEqual(["0003", TIKTOK_ICON, "skipped", "paid-plan", ""]);
	});

	it("checks no redirect for mail received through a Gmail mapping", async () => {
		const harness = profileNewsletter();

		await harness.run(eventBody({
			routing: { kind: "gmail", destinationAddresses: ["in-3f9a2c@read.place"], deliveryMode: "links" },
		}));

		expect(harness.redirectChecks).toEqual([]);
		expect(harness.published).toHaveLength(5);
	});
});

describe("a frozen selection replayed after some outputs reached All", () => {
	const twoLinks = { outputs: [linkOutputKey(formatEmailLinkOrdinal(0)), linkOutputKey(formatEmailLinkOrdinal(1))], truncated: false, selectedAt: NOW };

	it("skips an output already saved to All and submits the rest", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }), frozenSelection: twoLinks, savedOutputs: new Set([linkOutputKey(formatEmailLinkOrdinal(0))]) });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0001", url: "https://b.test/y" }]);
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 2 }]);
	});

	it("skips a saved issue output", async () => {
		const harness = makeHarness({
			derivedHtml: "https://a.test/x",
			inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }),
			frozenSelection: { outputs: [ISSUE_OUTPUT_KEY, linkOutputKey(formatEmailLinkOrdinal(0))], truncated: false, selectedAt: NOW },
			savedOutputs: new Set([ISSUE_OUTPUT_KEY]),
		});

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0000", url: "https://a.test/x" }]);
	});

	it("dispatches nothing when every output is saved, and still announces the full count", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }), frozenSelection: twoLinks, savedOutputs: new Set(twoLinks.outputs) });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.correlations).toEqual([]);
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 2 }]);
	});

	it("dispatches the same unsaved outputs when run twice", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }), frozenSelection: twoLinks, savedOutputs: new Set([linkOutputKey(formatEmailLinkOrdinal(0))]) });

		await harness.run(eventBody({ routing: gmailLinks }));
		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.correlations).toEqual([
			{ kind: "submit", outputKey: "link#0001", url: "https://b.test/y" },
			{ kind: "submit", outputKey: "link#0001", url: "https://b.test/y" },
		]);
	});

	it("does not resubmit an output the reader removed from All after it was saved", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }), frozenSelection: twoLinks, savedOutputs: new Set([linkOutputKey(formatEmailLinkOrdinal(0))]) });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0001", url: "https://b.test/y" }]);
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 2 }]);
	});

	it("submits every output when the completion row cannot be read", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }), completionMissing: true });

		await harness.run(eventBody({ routing: gmailLinks }));

		expect(harness.correlations.map(({ outputKey }) => outputKey)).toEqual(["link#0000", "link#0001"]);
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 2 }]);
	});

	it("completes a Gmail redrive with a failed barrier and every output saved, and announces the count", async () => {
		const harness = makeHarness({ derivedHtml: "https://a.test/x https://b.test/y", inboxAddress: makeInboxAddress({ readlist: DEFAULT_READLIST_SLUG }), frozenSelection: twoLinks, savedOutputs: new Set(twoLinks.outputs) });
		await harness.linkStore.markLinksExtractionFailed({ userId: USER, receivedAtMessageId: RAM });

		await harness.run(eventBody({ routing: gmailLinks }));

		const { meta } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(harness.correlations).toEqual([]);
		expect(meta).toMatchObject({ extractionFailed: false });
		expect(harness.outputsSelected).toEqual([{ userId: USER, receivedAtMessageId: RAM, outputCount: 2 }]);
	});
});

describe("an inbox-routed redrive after some links reached All", () => {
	const ONE_LINK = "https://a.test/x";
	const LINK_0 = linkOutputKey(formatEmailLinkOrdinal(0));

	const seedLink = async (
		harness: ReturnType<typeof makeHarness>,
		row: { ordinal: string; url: string; status: "pending" | "crawled" | "skipped" },
	) => {
		await harness.linkStore.putLink({
			userId: USER,
			receivedAtMessageId: RAM,
			ordinal: EmailLinkOrdinalSchema.parse(row.ordinal),
			url: row.url,
			resolvedUrl: undefined,
			status: row.status,
			title: undefined,
			excerpt: undefined,
			siteName: undefined,
			imageUrl: undefined,
			failureReason: undefined,
			skipReason: row.status === "skipped" ? "list-unsubscribe" : undefined,
			anchorText: undefined,
		});
	};

	const storedStatuses = async (harness: ReturnType<typeof makeHarness>) => {
		const { links } = await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		return links.map((link) => link.status);
	};

	const storedMeta = async (harness: ReturnType<typeof makeHarness>) =>
		(await harness.linkStore.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta;

	const judgeEverything = (category: "article" | "subscription"): TriageEmailLinks => async (input) => ({
		status: "triaged",
		categories: new Map(input.links.map((link) => [link.ordinal, category])),
	});

	it("sends each inbox link with its output key", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK });

		await harness.run(eventBody());

		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0000", url: ONE_LINK }]);
		expect(harness.completionReads).toEqual([{ userId: USER, receivedAtMessageId: RAM }]);
	});

	it("does not resubmit a pending inbox link already saved to All, and still publishes its preview", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK, savedOutputs: new Set([LINK_0]) });
		await seedLink(harness, { ordinal: "0000", url: ONE_LINK, status: "pending" });

		await harness.run(eventBody());

		expect(harness.submitted).toEqual([]);
		expect(harness.published).toEqual([{ ordinal: "0000", url: ONE_LINK }]);
		expect(await storedStatuses(harness)).toEqual(["pending"]);
	});

	it("submits a pending inbox link that has no acknowledgement", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK });
		await seedLink(harness, { ordinal: "0000", url: ONE_LINK, status: "pending" });

		await harness.run(eventBody());

		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0000", url: ONE_LINK }]);
		expect(harness.published).toEqual([{ ordinal: "0000", url: ONE_LINK }]);
	});

	it("submits once when the acknowledgement lands between two runs", async () => {
		const savedOutputs = new Set<EmailOutputKey>();
		const harness = makeHarness({ derivedHtml: ONE_LINK, savedOutputs });

		await harness.run(eventBody());
		savedOutputs.add(LINK_0);
		await harness.run(eventBody());

		expect(harness.submitted).toHaveLength(1);
		expect(harness.published).toHaveLength(2);
	});

	it("does not bring back a saved link the reader removed from All", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK, savedOutputs: new Set([LINK_0]) });

		await harness.run(eventBody());

		expect(harness.submitted).toEqual([]);
	});

	it("submits an inbox link when the completion row cannot be read", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK, completionMissing: true });

		await harness.run(eventBody());

		expect(harness.submitted).toHaveLength(1);
	});

	it("reads no completion for a free account", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK, subscription: FREE_SUBSCRIPTION });

		await harness.run(eventBody());

		expect(harness.completionReads).toEqual([]);
		expect(harness.submitted).toEqual([]);
		expect(harness.heldNotices).toHaveLength(1);
	});

	it("publishes the preview of a pending inbox row a later delivery judges non-article", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK, triageEmailLinks: judgeEverything("subscription") });
		await seedLink(harness, { ordinal: "0000", url: ONE_LINK, status: "pending" });

		await harness.run(eventBody());

		expect(await storedStatuses(harness)).toEqual(["pending"]);
		expect(harness.published).toEqual([{ ordinal: "0000", url: ONE_LINK }]);
		expect(harness.countsWrites).toEqual([{ kept: 1, skipped: 0, truncated: false }]);
	});

	it("replaces a failed barrier and reports the right count after previews finished", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK });
		await harness.linkStore.markLinksExtractionFailed({ userId: USER, receivedAtMessageId: RAM });
		await seedLink(harness, { ordinal: "0000", url: ONE_LINK, status: "crawled" });

		await harness.run(eventBody());

		expect(await storedMeta(harness)).toMatchObject({ extractionFailed: false, eligibleArticleCount: 1 });
	});

	it("leaves the healed barrier unchanged and dispatches nothing when run twice", async () => {
		const harness = makeHarness({ derivedHtml: ONE_LINK });
		await harness.linkStore.markLinksExtractionFailed({ userId: USER, receivedAtMessageId: RAM });
		await seedLink(harness, { ordinal: "0000", url: ONE_LINK, status: "crawled" });
		await harness.run(eventBody());
		const healed = await storedMeta(harness);

		await harness.run(eventBody());

		expect(await storedMeta(harness)).toEqual(healed);
		expect(harness.submitted).toEqual([]);
		expect(harness.published).toEqual([]);
	});

	it("does not count a skipped row among the eligible articles", async () => {
		const harness = makeHarness({ derivedHtml: `${ONE_LINK} https://b.test/y` });
		await seedLink(harness, { ordinal: "0000", url: ONE_LINK, status: "skipped" });

		await harness.run(eventBody());

		expect(await storedMeta(harness)).toMatchObject({ eligibleArticleCount: 1 });
	});

	it("keeps a pending inbox link in the readlist's list when a later delivery judges it non-article", async () => {
		let deliveries = 0;
		const harness = makeHarness({
			derivedHtml: ONE_LINK,
			inboxAddress: makeInboxAddress({ readlist: WORK }),
			triageEmailLinks: async (input) => {
				deliveries += 1;
				return judgeEverything(deliveries === 1 ? "article" : "subscription")(input);
			},
		});

		await harness.run(eventBody());
		await harness.run(eventBody());

		expect(harness.triaged.map(({ links }) => links.map(({ ordinal }) => ordinal))).toEqual([["0000"], ["0000"]]);
		expect(await storedStatuses(harness)).toEqual(["pending"]);
	});

	it("still triages an inbox-routed email whose completion row holds a selection, and selects nothing", async () => {
		const harness = makeHarness({
			derivedHtml: ONE_LINK,
			frozenSelection: { outputs: [LINK_0], truncated: false, selectedAt: NOW },
		});

		await harness.run(eventBody());

		expect(harness.triageCalls).toHaveLength(1);
		expect(harness.selectionWrites).toEqual([]);
		expect(harness.outputsSelected).toEqual([]);
		expect(harness.correlations).toEqual([{ kind: "submit", outputKey: "link#0000", url: ONE_LINK }]);
	});
});

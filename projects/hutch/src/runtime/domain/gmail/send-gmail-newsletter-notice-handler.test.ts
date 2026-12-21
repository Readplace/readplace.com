import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { ForwardableSenderSchema, GmailAccountEmailSchema, type ForwardableSender } from "@packages/domain/gmail";
import { InboxAddressSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { NewsletterNameSchema, type DetectNewsletters } from "@packages/domain/newsletter-catalog";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { GmailNewsletterNoticeProcessedEvent, SendGmailNewsletterNoticeCommand } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { Logger, noopLogger } from "@packages/logger";
import type { ReadlistDefinitionData } from "@packages/provider-contracts/article-store";
import type { GmailMonitoringCheckpoint, GmailMonitoringStore } from "@packages/provider-contracts/gmail-monitoring";
import type { EmailMessage } from "@packages/provider-contracts/email";
import { initGetEffectiveAccess } from "@packages/subscription-access";
import { initInMemorySubscriptionProviders } from "@packages/test-fixtures/providers/subscription-providers";
import { initInMemoryGmailConnection } from "@packages/test-fixtures/providers/gmail-connection";
import { initInMemoryGmailMonitoring } from "@packages/test-fixtures/providers/gmail-monitoring";
import { initInMemoryGmailMapping } from "@packages/test-fixtures/providers/gmail-mapping";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { GmailNewsletterNoticeEmail } from "../../web/auth/gmail-newsletter-notice-email";
import { initSendGmailNewsletterNoticeHandler, type RenderNewsletterNotice } from "./send-gmail-newsletter-notice-handler";
import type { UserContact } from "@packages/provider-contracts/auth";

async function findNotice(
	store: Pick<GmailMonitoringStore, "listNotices">,
	{ userId, senderEmail }: Parameters<GmailMonitoringStore["markNoticeSent"]>[0],
) {
	let pageToken: string | undefined;
	do {
		const page = await store.listNotices({ userId, pageToken });
		const notice = page.notices.find((candidate) => candidate.senderEmail === senderEmail);
		if (notice) return notice;
		pageToken = page.nextPageToken;
	} while (pageToken);
	return undefined;
}

const USER = UserIdSchema.parse("reader");
const SENDER = ForwardableSenderSchema.parse("letter@example.com");
const SECOND = ForwardableSenderSchema.parse("digest@another.example");
const THIRD = ForwardableSenderSchema.parse("news@wildcard.example");
const ACCOUNT = GmailAccountEmailSchema.parse("gmail-user@gmail.com");
const GATEWAY = InboxAddressSchema.parse("gmail-reader@read.place");
const NOW = Date.parse("2026-10-04T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1_000;
const WORK: ReadlistDefinitionData = { slug: ReadlistSlugSchema.parse("work"), label: "Work", createdAt: new Date(NOW) };

function contactFor(email: string): UserContact {
	return { email, emailVerified: true, queueDigestOptOutAt: undefined, registeredAt: undefined, earlyIntentionalSaves: 0 };
}

function recognizing(newsletters: [ForwardableSender, string | undefined][]): DetectNewsletters {
	return async () => ({
		status: "available",
		recognized: new Map(newsletters.map(([from, name]) => [from, name === undefined ? { from, name: undefined, match: "domain-wildcard" } : { from, name: NewsletterNameSchema.parse(name), match: "exact" }])),
	});
}

async function harness() {
	let instant = NOW;
	const now = () => new Date(instant);
	const connections = initInMemoryGmailConnection({ now });
	const monitoring = initInMemoryGmailMonitoring({ now });
	const mappings = initInMemoryGmailMapping({ now });
	const subscriptions = initInMemorySubscriptionProviders({ now });
	await connections.createConnection({ userId: USER, gatewayAddress: GATEWAY });
	await connections.recordAccountEmail({ userId: USER, accountEmail: ACCOUNT });
	const checkpoint: GmailMonitoringCheckpoint = { userId: USER, generation: "run", page: 0, mailboxId: "mailbox", accountEmail: ACCOUNT, gatewayAddress: GATEWAY, mode: "arrivals", initializing: false, historyId: "100", pageToken: undefined, scannedCount: 0, lastCheckedAt: NOW };
	await monitoring.startRun({ checkpoint, previous: undefined });
	const observe = (senderEmail: ForwardableSender) => monitoring.observeSender({ checkpoint, observation: { email: senderEmail, name: undefined, approved: true }, notify: true });
	await observe(SENDER);
	const published: { event: unknown; detail: unknown }[] = [];
	const sent: EmailMessage[] = [];
	const deps = { connections, monitoring, mappings, detectNewsletters: recognizing([[SENDER, "Example Letter"], [SECOND, "Another Digest"], [THIRD, undefined]]), listReadlistDefinitions: async (): Promise<ReadlistDefinitionData[]> => [WORK], findUserContactByUserId: async (): Promise<UserContact | null> => contactFor("readplace-account@example.com"), getEffectiveAccess: initGetEffectiveAccess({ findSubscriptionByUserId: subscriptions.findByUserId, now }), sendEmail: async (message: EmailMessage) => { sent.push(message); }, founderAvatarUrl: "https://static.test/fayner.jpg", gmailPageUrl: "https://readplace.test/newsletters/gmail", renderNewsletterNotice: GmailNewsletterNoticeEmail, now, publishEvent: (async (event, detail) => { published.push({ event, detail }); }) as PublishEvent, logger: Logger.from(noopLogger) };
	async function run(records = [{ messageId: "notice", body: JSON.stringify({ detail: { userId: USER } }) }]) {
		const response = await initSendGmailNewsletterNoticeHandler(deps)(buildSqsEvent(records), buildLambdaContext(), () => {}); assert(response); return response;
	}
	const status = async (senderEmail: ForwardableSender) => (await findNotice(monitoring, { userId: USER, senderEmail }))?.status;
	return { deps, checkpoint, connections, subscriptions, monitoring, mappings, sent, published, run, observe, status, advance: (ms = 120_001) => { instant += ms; } };
}

function links(html: string) {
	return [...parseHTML(html).document.querySelectorAll("a")].map((anchor) => {
		const url = new URL(anchor.getAttribute("href") ?? "");
		return { text: anchor.textContent, sender: url.searchParams.get("readlist_choice_for"), utmContent: url.searchParams.get("utm_content") };
	});
}

const sentEvent = (senderEmail: ForwardableSender) => ({ event: GmailNewsletterNoticeProcessedEvent, detail: { userId: USER, senderEmail, outcome: "sent" } });
const suppressedEvent = (senderEmail: ForwardableSender) => ({ event: GmailNewsletterNoticeProcessedEvent, detail: { userId: USER, senderEmail, outcome: "suppressed" } });
const LEASE_PASSED_MS = 120_001;

type Harness = Awaited<ReturnType<typeof harness>>;

async function stick(h: Harness, options: { leasePassed: boolean } = { leasePassed: true }) {
	const sendEmail = h.deps.sendEmail;
	h.deps.sendEmail = async (message) => { h.sent.push(message); throw new Error("Ambiguous acceptance"); };
	assert.deepEqual(await h.run(), { batchItemFailures: [{ itemIdentifier: "notice" }] });
	h.deps.sendEmail = sendEmail;
	if (options.leasePassed) h.advance(LEASE_PASSED_MS);
}

async function reconnect(h: Harness) {
	const gatewayAddress = InboxAddressSchema.parse("gmail-recon2@read.place");
	await h.connections.createConnection({ userId: USER, gatewayAddress });
	await h.connections.recordAccountEmail({ userId: USER, accountEmail: ACCOUNT });
	const next: GmailMonitoringCheckpoint = { ...h.checkpoint, mailboxId: "new-mailbox", gatewayAddress };
	await h.monitoring.startRun({ checkpoint: next, previous: h.checkpoint });
	await h.monitoring.observeSender({ checkpoint: next, observation: { email: SENDER, name: undefined, approved: true }, notify: true });
}

function renameForFreshRender(h: Harness) {
	h.deps.detectNewsletters = recognizing([[SENDER, "Renamed"]]);
	h.deps.findUserContactByUserId = async () => contactFor("renamed-account@example.com");
}

describe("approved Gmail newsletter notices", () => {
	it("writes the notice in the language stored on the reader's account", async () => {
		const h = await harness();
		h.deps.findUserContactByUserId = async () => ({ ...contactFor("readplace-account@example.com"), locale: "en-AU" });
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.match(h.sent[0].text ?? "", /Readplace recognises Example Letter in your Gmail/);
		assert.match(h.sent[0].html, /<html lang="en-AU">/);
	});

	it("writes the notice in the language the reader's browser last asked for when the account follows System Settings", async () => {
		const h = await harness();
		h.deps.findUserContactByUserId = async () => ({ ...contactFor("readplace-account@example.com"), systemLocale: "en-AU" });
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.match(h.sent[0].text ?? "", /Readplace recognises Example Letter in your Gmail/);
		assert.match(h.sent[0].html, /<html lang="en-AU">/);
	});
	it("sends one newsletter's notice to the Readplace account email with a tracked sender-selected CTA and a permanent receipt", async () => {
		const h = await harness();
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		const message = h.sent[0];
		assert.equal(message.from, "Readplace <readplace@readplace.com>");
		assert.equal(message.replyTo, "fayner@readplace.com");
		assert.equal(message.to, "readplace-account@example.com");
		assert.equal(message.subject, "Choose readlists for Example Letter");
		assert.match(message.text ?? "", /letter@example.com/);
		assert.match(message.text ?? "", /future emails/);
		assert.match(message.text ?? "", /earlier unread messages from the last 30 days/);
		assert.match(message.idempotencyKey ?? "", /^gmail-newsletter\/[a-f0-9]{64}$/);
		const document = parseHTML(message.html).document;
		const link = document.querySelector("a"); assert(link);
		assert.equal(link.textContent, "Choose readlists");
		const url = new URL(link.getAttribute("href") ?? "");
		assert.equal(url.pathname, "/newsletters/gmail");
		assert.equal(url.searchParams.get("sender"), SENDER);
		assert.equal(url.searchParams.get("notification"), "1");
		assert.equal(url.searchParams.get("readlist_choice_for"), SENDER);
		assert.equal(url.searchParams.get("utm_medium"), "email");
		assert.equal(await h.status(SENDER), "sent");
		await h.run();
		assert.equal(h.sent.length, 1);
		assert.deepEqual(h.published, [sentEvent(SENDER)]);
	});
	it("groups every newsletter waiting for a notice into one email that links each to its own readlist choice", async () => {
		const h = await harness();
		await h.observe(SECOND);
		await h.observe(THIRD);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		const [message] = h.sent;
		assert.equal(message.subject, "Choose readlists for 3 newsletters");
		assert.deepEqual(links(message.html), [
			{ text: "Another Digest", sender: SECOND, utmContent: "choose-readlist" },
			{ text: SECOND, sender: SECOND, utmContent: "choose-readlist" },
			{ text: "Example Letter", sender: SENDER, utmContent: "choose-readlist" },
			{ text: SENDER, sender: SENDER, utmContent: "choose-readlist" },
			{ text: THIRD, sender: THIRD, utmContent: "choose-readlist" },
			{ text: "Choose readlists", sender: null, utmContent: "choose-readlists" },
		]);
		assert.match(message.text ?? "", /^Example Letter \(letter@example\.com\): https:\/\/readplace\.test\/newsletters\/gmail\?sender=letter%40example\.com/m);
		const opens = [...parseHTML(message.html).document.querySelectorAll("a")].map((anchor) => {
			const params = new URL(anchor.getAttribute("href") ?? "").searchParams;
			return `${params.get("utm_content")}:${params.get("add")}`;
		});
		assert.deepEqual([...new Set(opens)].sort(), ["choose-readlist:null", "choose-readlists:1"]);
		assert.deepEqual([await h.status(SENDER), await h.status(SECOND), await h.status(THIRD)], ["sent", "sent", "sent"]);
		assert.deepEqual(h.published, [sentEvent(SECOND), sentEvent(SENDER), sentEvent(THIRD)]);
	});
	it("holds newsletters found within seven days of the last notice, then sends them together in one email", async () => {
		const h = await harness();
		await h.run();
		await h.observe(SECOND);
		await h.observe(THIRD);
		h.advance(7 * DAY_MS - 1);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal(await h.status(SECOND), "pending");
		h.advance(1);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 2);
		assert.equal(h.sent[1].subject, "Choose readlists for 2 newsletters");
		assert.deepEqual(links(h.sent[1].html).map((link) => link.sender), [SECOND, SECOND, THIRD, null]);
		assert.deepEqual(h.published, [sentEvent(SENDER), sentEvent(SECOND), sentEvent(THIRD)]);
	});
	it("holds every notice while All is the reader's only readlist, then announces them together once the reader adds another", async () => {
		const h = await harness();
		await h.observe(SECOND);
		h.deps.listReadlistDefinitions = async () => [];
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 0);
		assert.deepEqual([await h.status(SENDER), await h.status(SECOND)], ["pending", "pending"]);
		assert.equal(await h.monitoring.findNoticeBatch(USER), undefined);
		assert.deepEqual(h.published, []);
		h.deps.listReadlistDefinitions = async () => [WORK];
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal(h.sent[0].subject, "Choose readlists for 2 newsletters");
		assert.deepEqual(h.published, [sentEvent(SECOND), sentEvent(SENDER)]);
	});
	it("leaves out a newsletter that no longer qualifies and announces the rest", async () => {
		const h = await harness();
		await h.observe(SECOND);
		await h.mappings.addSenderToFilter({ userId: USER, accountEmail: ACCOUNT, senderEmail: SECOND });
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal(h.sent[0].subject, "Choose readlists for Example Letter");
		assert.equal(await h.status(SECOND), "cancelled");
		assert.deepEqual(h.published, [{ event: GmailNewsletterNoticeProcessedEvent, detail: { userId: USER, senderEmail: SECOND, outcome: "suppressed" } }, sentEvent(SENDER)]);
	});
	it("supports nameless wildcard recognition and escapes catalog text in the email", async () => {
		const h = await harness();
		h.deps.detectNewsletters = recognizing([[SENDER, undefined]]);
		await h.run(); assert.equal(h.sent[0].subject, `Choose readlists for ${SENDER}`);
		assert.match(h.sent[0].html, /Readplace recognizes this newsletter/);
		const other = await harness();
		other.deps.detectNewsletters = recognizing([[SENDER, "<script>alert(1)</script>"]]);
		await other.run();
		assert.match(other.sent[0].html, /&lt;script&gt;alert/);
	});
	it.each(["mapped", "revoked", "disconnecting", "disconnected", "changed-account", "changed-gateway", "changed-checkpoint", "unapproved", "missing-email", "free-plan"])("suppresses %s immediately before sending", async (condition) => {
		const h = await harness();
		if (condition === "mapped") await h.mappings.addSenderToFilter({ userId: USER, accountEmail: ACCOUNT, senderEmail: SENDER });
		if (condition === "revoked") await h.connections.markRevoked({ userId: USER, reason: "invalid-grant" });
		if (condition === "disconnecting") await h.connections.markDisconnectRequested({ userId: USER });
		if (condition === "disconnected") await h.connections.deleteConnection(USER);
		if (condition === "changed-account") await h.connections.recordAccountEmail({ userId: USER, accountEmail: GmailAccountEmailSchema.parse("other@gmail.com") });
		if (condition === "changed-gateway") await h.connections.createConnection({ userId: USER, gatewayAddress: InboxAddressSchema.parse("gmail-others@read.place") });
		if (condition === "changed-checkpoint") await h.monitoring.startRun({ checkpoint: { ...h.checkpoint, mailboxId: "new-mailbox" }, previous: h.checkpoint });
		if (condition === "unapproved") h.deps.detectNewsletters = recognizing([]);
		if (condition === "missing-email") h.deps.findUserContactByUserId = async () => null;
		if (condition === "free-plan") await h.subscriptions.upsertTrialing({ userId: USER, trialEndsAt: new Date(NOW - 1).toISOString() });
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 0);
		assert.equal(await h.status(SENDER), "cancelled");
		assert.equal(await h.monitoring.findNoticeBatch(USER), undefined);
		assert.deepEqual(h.published, [{ event: GmailNewsletterNoticeProcessedEvent, detail: { userId: USER, senderEmail: SENDER, outcome: "suppressed" } }]);
	});
	it("sends nothing when no newsletter is waiting for a notice", async () => {
		const h = await harness(); await h.monitoring.cancelNotice({ userId: USER, senderEmail: SENDER }); await h.run();
		await h.monitoring.deleteAllByUserId(USER); await h.run();
		assert.equal(h.sent.length, 0);
		assert.deepEqual(h.published, []);
	});
	it("retries catalog failures without claiming or mutating the pending notice", async () => {
		const h = await harness(); h.deps.detectNewsletters = async () => ({ status: "unavailable" });
		assert.deepEqual(await h.run(), { batchItemFailures: [{ itemIdentifier: "notice" }] });
		assert.equal(await h.status(SENDER), "pending");
		assert.equal(await h.monitoring.findNoticeBatch(USER), undefined);
		assert.equal(h.sent.length, 0);
	});
	it("reuses the exact persisted payload after ambiguous transport failure despite catalog and user-email changes", async () => {
		const h = await harness();
		h.deps.sendEmail = async (message) => { h.sent.push(message); throw new Error("Transport timed out after acceptance"); };
		assert.deepEqual(await h.run(), { batchItemFailures: [{ itemIdentifier: "notice" }] });
		const first = h.sent[0];
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "sending");
		assert.deepEqual(await h.run(), { batchItemFailures: [{ itemIdentifier: "notice" }] });
		assert.equal(h.sent.length, 1);
		h.advance();
		h.deps.findUserContactByUserId = async () => contactFor("renamed-account@example.com");
		h.deps.detectNewsletters = recognizing([[SENDER, "Renamed"]]);
		h.deps.sendEmail = async (message) => { h.sent.push(message); };
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.deepEqual(h.sent[1], first);
		assert.equal(await h.status(SENDER), "sent");
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
	});
	it("retries a notice claimed before notices were grouped with its original payload and retry key", async () => {
		const h = await harness();
		const notice = await findNotice(h.monitoring, { userId: USER, senderEmail: SENDER });
		assert(notice);
		const original: EmailMessage = {
			from: "Fayner from Readplace <fayner@readplace.com>",
			to: "readplace-account@example.com",
			subject: "Choose a readlist for Example Letter",
			html: '<a href="https://readplace.test/newsletters/gmail?notification=1">Choose a readlist</a>',
			text: "Choose a readlist",
			idempotencyKey: "gmail-newsletter/original-key",
		};
		await h.monitoring.claimNotice({ notice, message: original });
		const info = jest.fn();
		const error = jest.fn();
		h.deps.logger = Logger.from({ ...noopLogger, info, error });
		assert.deepEqual(await h.run(), { batchItemFailures: [{ itemIdentifier: "notice" }] });
		assert.deepEqual(JSON.parse(info.mock.calls[0][0]), {
			level: "INFO", message: "Gmail newsletter notice already claimed; retry after the lease", messageId: "notice", receiveCount: 1,
		});
		expect(error).not.toHaveBeenCalled();
		h.advance();

		assert.deepEqual(await h.run(), { batchItemFailures: [] });

		assert.deepEqual(h.sent, [original]);
		assert.equal(await h.status(SENDER), "sent");
		assert.deepEqual(h.published, [sentEvent(SENDER)]);
	});
	it("accepts a command queued before notices were grouped that still names one sender", async () => {
		const h = await harness();
		await h.observe(SECOND);
		assert.deepEqual(await h.run([{ messageId: "queued", body: JSON.stringify({ detail: { userId: USER, senderEmail: SENDER } }) }]), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal(h.sent[0].subject, "Choose readlists for 2 newsletters");
	});
	it("serializes concurrent deliveries, then acknowledges duplicates against a sent receipt", async () => {
		const h = await harness();
		const responses = await Promise.all([h.run(), h.run()]);
		assert.equal(h.sent.length, 1);
		assert.equal(responses.flatMap((response) => response.batchItemFailures).length, 1);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
	});
	it("unblocks a reader whose delivery stayed unresolved past the provider window, without resending, and notifies them after the interval", async () => {
		const h = await harness();
		await stick(h);
		h.advance(DAY_MS);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.deepEqual(await h.monitoring.findNoticeBatch(USER), { userId: USER, status: "idle", lastSentAt: NOW });
		assert.equal(await h.status(SENDER), "pending");
		renameForFreshRender(h);
		h.advance(7 * DAY_MS - DAY_MS - LEASE_PASSED_MS);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 2);
		assert.equal(h.sent[1].to, "renamed-account@example.com");
		assert.equal(h.sent[1].subject, "Choose readlists for Renamed");
		assert.equal(await h.status(SENDER), "sent");
	});
	it("retries event publication without resending an email the provider already accepted", async () => {
		const h = await harness();
		const publishEvent = h.deps.publishEvent;
		h.deps.publishEvent = async () => { throw new Error("EventBridge failed"); };
		assert.deepEqual(await h.run(), { batchItemFailures: [{ itemIdentifier: "notice" }] });
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "sending");
		h.deps.publishEvent = publishEvent;
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.deepEqual(h.published, [sentEvent(SENDER)]);
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
	});
	it("settles a delivered notice email whose bookkeeping failed for longer than the provider window, and keeps notifying the reader", async () => {
		const h = await harness();
		const publishEvent = h.deps.publishEvent;
		h.deps.publishEvent = async () => { throw new Error("EventBridge outage"); };
		await h.run();
		h.advance(DAY_MS + 1);
		h.deps.publishEvent = publishEvent;
		await h.observe(SECOND);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
		assert.equal(await h.status(SECOND), "pending");
		h.advance(7 * DAY_MS);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent[1]?.subject, "Choose readlists for Another Digest");
	});
	it("records only the listed newsletters that were sent when settling a delivered notice email", async () => {
		const h = await harness();
		await h.observe(SECOND);
		const message: EmailMessage = { from: "Readplace <readplace@readplace.com>", to: "readplace-account@example.com", subject: "Choose readlists for 2 newsletters", html: "<p>Choose readlists</p>", idempotencyKey: "gmail-newsletter/settled" };
		await h.monitoring.claimNoticeBatch({ userId: USER, senders: [SENDER, SECOND], message, lastSentBefore: 0 });
		await h.monitoring.cancelNotice({ userId: USER, senderEmail: SENDER });
		await h.monitoring.markNoticeSent({ userId: USER, senderEmail: SECOND });
		h.advance();
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.deepEqual(h.sent, []);
		assert.deepEqual(h.published, [sentEvent(SECOND)]);
		assert.equal(await h.status(SENDER), "cancelled");
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
	});
	it("reads every page of a reader's waiting notices before choosing the ten pending longest", async () => {
		const h = await harness();
		const bulk = Array.from({ length: 29 }, (_, index) => ForwardableSenderSchema.parse(`news${String(index).padStart(2, "0")}@bulk.example`));
		for (const senderEmail of bulk) { h.advance(60_000); await h.observe(senderEmail); }
		for (const senderEmail of bulk.slice(0, 18)) await h.mappings.addSenderToFilter({ userId: USER, accountEmail: ACCOUNT, senderEmail });
		h.deps.detectNewsletters = recognizing([[SENDER, "Example Letter"], ...bulk.map((senderEmail): [ForwardableSender, string | undefined] => [senderEmail, undefined])]);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal(h.sent[0].subject, "Choose readlists for 10 newsletters");
		assert.deepEqual(new Set(links(h.sent[0].html).map((link) => link.sender)), new Set([SENDER, ...bulk.slice(18, 27), null]));
		assert.deepEqual(await Promise.all(bulk.slice(0, 18).map((senderEmail) => h.status(senderEmail))), Array.from({ length: 18 }, () => "cancelled"));
		assert.deepEqual(await Promise.all([SENDER, ...bulk.slice(18, 27)].map((senderEmail) => h.status(senderEmail))), Array.from({ length: 10 }, () => "sent"));
		assert.deepEqual(await Promise.all(bulk.slice(27).map((senderEmail) => h.status(senderEmail))), ["pending", "pending"]);
		assert.deepEqual(h.published, [
			...bulk.slice(0, 18).map((senderEmail) => ({ event: GmailNewsletterNoticeProcessedEvent, detail: { userId: USER, senderEmail, outcome: "suppressed" } })),
			...[SENDER, ...bulk.slice(18, 27)].map(sentEvent),
		]);
	});
	it("sends the ten newsletters pending longest, keeps the rest pending, and lists them in the next weekly email", async () => {
		const h = await harness();
		const bulk = Array.from({ length: 11 }, (_, index) => ForwardableSenderSchema.parse(`news${String(index).padStart(2, "0")}@bulk.example`));
		for (const senderEmail of bulk) { h.advance(60 * 60 * 1_000); await h.observe(senderEmail); }
		h.deps.detectNewsletters = recognizing([[SENDER, "Example Letter"], ...bulk.map((senderEmail): [ForwardableSender, string | undefined] => [senderEmail, undefined])]);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal(h.sent[0].subject, "Choose readlists for 10 newsletters");
		assert.deepEqual(new Set(links(h.sent[0].html).map((link) => link.sender)), new Set([SENDER, ...bulk.slice(0, 9), null]));
		assert.match(h.sent[0].text ?? "", /2 more newsletters are waiting and will be in your next email in about 7 days\./);
		assert.deepEqual(await Promise.all(bulk.slice(9).map((senderEmail) => h.status(senderEmail))), ["pending", "pending"]);
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
		assert.deepEqual(h.published, [SENDER, ...bulk.slice(0, 9)].map(sentEvent));
		h.advance(7 * DAY_MS - 1);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		h.advance(1);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 2);
		assert.equal(h.sent[1].subject, "Choose readlists for 2 newsletters");
		assert.deepEqual(links(h.sent[1].html).map((link) => link.sender), [bulk[9], bulk[10], null]);
		assert.doesNotMatch(h.sent[1].text ?? "", /more newsletter/);
		assert.deepEqual(await Promise.all([SENDER, ...bulk].map((senderEmail) => h.status(senderEmail))), Array.from({ length: 12 }, () => "sent"));
		assert.deepEqual(h.published, [SENDER, ...bulk].map(sentEvent));
	});
	it("fails malformed records independently of valid tagged EventBridge commands", async () => {
		const h = await harness();
		assert.deepEqual(await h.run([
			{ messageId: "bad", body: "invalid" },
			{ messageId: "valid", body: JSON.stringify({ "detail-type": SendGmailNewsletterNoticeCommand.detailType, detail: { userId: USER } }) },
		]), { batchItemFailures: [{ itemIdentifier: "bad" }] });
		assert.equal(h.sent.length, 1);
	});
});

describe("redriving a stuck notice email", () => {
	it("does not send a stuck email to a reader who disconnected Gmail, and keeps the notice for a later reconnect", async () => {
		const h = await harness();
		await stick(h);
		await h.connections.deleteConnection(USER);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.deepEqual(await h.monitoring.findNoticeBatch(USER), { userId: USER, status: "idle", lastSentAt: NOW });
		assert.equal(await h.status(SENDER), "pending");
		assert.deepEqual(h.published, []);
	});
	it("a second run of the same message after abandoning sends nothing and changes nothing", async () => {
		const h = await harness();
		await stick(h);
		await h.connections.deleteConnection(USER);
		await h.run();
		const batch = await h.monitoring.findNoticeBatch(USER);
		const notice = await findNotice(h.monitoring, { userId: USER, senderEmail: SENDER });
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.deepEqual(await h.monitoring.findNoticeBatch(USER), batch);
		assert.deepEqual(await findNotice(h.monitoring, { userId: USER, senderEmail: SENDER }), notice);
	});
	it("announces the sender again after a reconnect once the interval has passed", async () => {
		const h = await harness();
		await stick(h);
		await h.connections.deleteConnection(USER);
		await h.run();
		await reconnect(h);
		renameForFreshRender(h);
		h.advance(7 * DAY_MS - LEASE_PASSED_MS);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 2);
		assert.equal(h.sent[1].to, "renamed-account@example.com");
		assert.equal(h.sent[1].subject, "Choose readlists for Renamed");
		assert.equal(await h.status(SENDER), "sent");
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
		assert.deepEqual(h.published, [sentEvent(SENDER)]);
	});
	it.each(["revoked", "disconnecting", "changed-account", "changed-gateway", "changed-checkpoint"])("refuses the stored email when the connection is %s", async (condition) => {
		const h = await harness();
		await stick(h);
		if (condition === "revoked") await h.connections.markRevoked({ userId: USER, reason: "invalid-grant" });
		if (condition === "disconnecting") await h.connections.markDisconnectRequested({ userId: USER });
		if (condition === "changed-account") await h.connections.recordAccountEmail({ userId: USER, accountEmail: GmailAccountEmailSchema.parse("other@gmail.com") });
		if (condition === "changed-gateway") {
			await h.connections.createConnection({ userId: USER, gatewayAddress: InboxAddressSchema.parse("gmail-others@read.place") });
			await h.connections.recordAccountEmail({ userId: USER, accountEmail: ACCOUNT });
		}
		if (condition === "changed-checkpoint") await h.monitoring.startRun({ checkpoint: { ...h.checkpoint, mailboxId: "new-mailbox" }, previous: h.checkpoint });
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.deepEqual(await h.monitoring.findNoticeBatch(USER), { userId: USER, status: "idle", lastSentAt: NOW });
		assert.equal(await h.status(SENDER), "pending");
	});
	it("sends the stored email when the reconnected mailbox has re-observed the sender", async () => {
		const h = await harness();
		await stick(h);
		await h.connections.deleteConnection(USER);
		await reconnect(h);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 2);
		assert.deepEqual(h.sent[1], h.sent[0]);
		assert.equal(await h.status(SENDER), "sent");
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
	});
	it("does not send a stored email listing a sender the reader has since mapped, and sends the others a fresh email after the interval", async () => {
		const h = await harness();
		await h.observe(SECOND);
		await stick(h);
		await h.mappings.addSenderToFilter({ userId: USER, accountEmail: ACCOUNT, senderEmail: SENDER });
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
		assert.deepEqual([await h.status(SENDER), await h.status(SECOND)], ["pending", "pending"]);
		h.advance(7 * DAY_MS - LEASE_PASSED_MS);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 2);
		assert.equal(h.sent[1].subject, "Choose readlists for Another Digest");
		assert.deepEqual(links(h.sent[1].html).map((link) => link.sender), [SECOND]);
		assert.deepEqual([await h.status(SENDER), await h.status(SECOND)], ["cancelled", "sent"]);
		assert.deepEqual(h.published, [suppressedEvent(SENDER), sentEvent(SECOND)]);
	});
	it("does not send a stored email listing a sender the catalog no longer approves", async () => {
		const h = await harness();
		await stick(h);
		h.deps.detectNewsletters = recognizing([]);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 1);
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
		assert.equal(await h.status(SENDER), "pending");
	});
	it("a redrive a week after the first attempt finishes the work in one run", async () => {
		const h = await harness();
		await stick(h);
		renameForFreshRender(h);
		h.advance(7 * DAY_MS);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(h.sent.length, 2);
		assert.equal(h.sent[1].to, "renamed-account@example.com");
		assert.equal(h.sent[1].subject, "Choose readlists for Renamed");
		assert.equal(await h.status(SENDER), "sent");
		assert.deepEqual(await h.monitoring.findNoticeBatch(USER), { userId: USER, status: "idle", lastSentAt: NOW + LEASE_PASSED_MS + 7 * DAY_MS });
	});
	it("a redrive a week later for a disconnected reader cancels the notice and sends nothing", async () => {
		const h = await harness();
		await stick(h);
		await h.connections.deleteConnection(USER);
		h.advance(7 * DAY_MS);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(await h.status(SENDER), "cancelled");
		assert.deepEqual(h.published, [suppressedEvent(SENDER)]);
		assert.equal(h.sent.length, 1);
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
	});
	it("does not take a stuck batch from a worker holding its lease", async () => {
		const h = await harness();
		await stick(h, { leasePassed: false });
		await h.connections.deleteConnection(USER);
		assert.deepEqual(await h.run(), { batchItemFailures: [{ itemIdentifier: "notice" }] });
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "sending");
		assert.equal(h.sent.length, 1);
		h.advance();
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal((await h.monitoring.findNoticeBatch(USER))?.status, "idle");
	});
	it("leaves no rows behind when the account was erased before the redrive", async () => {
		const h = await harness();
		await stick(h);
		await h.monitoring.deleteAllByUserId(USER);
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(await h.monitoring.findNoticeBatch(USER), undefined);
		assert.equal(await findNotice(h.monitoring, { userId: USER, senderEmail: SENDER }), undefined);
	});
});

describe("provider acceptance and receipt retries", () => {
	it("sends one provider email after acceptance is ambiguous and the queue retries with the same idempotency key", async () => {
		const h = await harness();
		const accepted = new Map<string, EmailMessage>();
		let requests = 0;
		h.deps.sendEmail = async (message) => {
			assert(message.idempotencyKey);
			if (!accepted.has(message.idempotencyKey)) accepted.set(message.idempotencyKey, message);
			requests++;
			if (requests === 1) throw new Error("Provider accepted the email but its response timed out");
		};
		await h.run(); h.advance();
		assert.deepEqual(await h.run(), { batchItemFailures: [] });
		assert.equal(requests, 2);
		assert.equal(accepted.size, 1);
		assert.equal(await h.status(SENDER), "sent");
	});
});

describe("notice rendering", () => {
	it("hands the renderer choice links built from the given Gmail page URL and sends what it renders", async () => {
		const h = await harness();
		const rendered: Parameters<RenderNewsletterNotice>[0][] = [];
		const fake: RenderNewsletterNotice = (input) => {
			rendered.push(input);
			return { subject: "fake", to: (mediaType) => mediaType === "text/html" ? "<p>fake</p>" : "fake" };
		};
		const deps = { ...h.deps, gmailPageUrl: "https://other.test/x/gmail", renderNewsletterNotice: fake };
		const response = await initSendGmailNewsletterNoticeHandler(deps)(buildSqsEvent([{ messageId: "notice", body: JSON.stringify({ detail: { userId: USER } }) }]), buildLambdaContext(), () => {});
		assert.deepEqual(response, { batchItemFailures: [] });
		assert.equal(rendered.length, 1);
		const [input] = rendered;
		assert.ok(input.gmailUrl.startsWith("https://other.test/x/gmail?"));
		assert.ok(input.newsletters.length > 0);
		for (const newsletter of input.newsletters) assert.ok(newsletter.choiceUrl.startsWith("https://other.test/x/gmail?"));
		assert.equal(new URL(input.newsletters[0].choiceUrl).searchParams.get("readlist_choice_for"), SENDER);
		assert.equal(h.sent.length, 1);
		assert.equal(h.sent[0].subject, "fake");
		assert.equal(h.sent[0].html, "<p>fake</p>");
		assert.equal(h.sent[0].text, "fake");
	});
});

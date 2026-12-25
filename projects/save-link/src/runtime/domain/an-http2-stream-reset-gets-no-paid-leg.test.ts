import assert from "node:assert/strict";
import type { SQSEvent } from "aws-lambda";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { markCrawlExhausted, markCrawlFailed, type TransitionAndPersist } from "@packages/domain/article-aggregate";
import type { Logger } from "@packages/logger";
import { CurlFetchFailure, initCrawlArticle, initCrawlFetch, rejectDocumentLandingPage } from "@packages/crawl-article";
import { type FinalizeArticle, initCrawlAndFinalizeArticle } from "@packages/finalize-article";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { PutTierSource } from "@packages/tier-source";
import {
	RecrawlContentExtractedEvent,
	RecrawlLinkInitiatedEvent,
	RenderCrawlCommand,
	SaveLinkCommand,
	SimpleCrawlUnsupportedEvent,
	TierContentExtractedEvent,
} from "@packages/infra-components";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { initEmitSimpleCrawlUnsupported } from "../dep-bundles/events";
import { initSaveLinkCommandHandler } from "./save-link/save-link-command-handler";
import { initRecrawlLinkInitiatedHandler } from "./save-link/recrawl-link-initiated-handler";
import { initSimpleCrawlUnsupportedPolicyHandler } from "./simple-crawl-unsupported-policy/simple-crawl-unsupported-policy-handler";
import { initRenderCrawlHandler } from "./render-crawl/render-crawl-handler";
import type { BrowserEgress, RenderOutcome } from "./render-crawl/render-page.types";

const ARTICLE = "https://publisher.example/how-to-better-listener/";
const CAPTURE = `https://web.archive.org/web/20261101000000/${ARTICLE}`;
const SAVE_ATTEMPT = SaveAttemptIdSchema.parse("attempt-http2-stream-reset");
const READER = UserIdSchema.parse("reader-1");
const NOW = () => new Date("2026-12-04T00:00:00.000Z");
const ARTICLE_HTML = `<html><head><title>How to be a better listener</title></head><body><article>${"<p>Listening well means giving the other person your whole attention.</p>".repeat(20)}</article></body></html>`;
const UNREADABLE_HTML = "<html><body>Empty article</body></html>";
const NO_REQUESTS = {
	proxiedRequestLimit: 40,
	continued: 1,
	continuedProxied: 0,
	continuedDirect: 1,
	continuedNavigations: 1,
	abortedByBudget: 0,
	abortedByType: 0,
	abortedBy: { type: 0, address: 0, budget: 0 },
	continuedByResourceType: { document: 1 },
};
const PUBLISHER_HOSTS = { initialSite: "publisher.example", finalSite: "publisher.example", buckets: [], overflowedRequests: 0 };

type Published = { detailType: string; body: string };
type LogLine = { level: "info" | "warn" | "error"; message: string; fields: unknown };

function capturingLogger(lines: LogLine[]): Logger {
	return {
		info: (...[message, fields]: unknown[]) => { lines.push({ level: "info", message: String(message), fields }); },
		warn: (...[message, fields]: unknown[]) => { lines.push({ level: "warn", message: String(message), fields }); },
		error: (message, fields) => { lines.push({ level: "error", message, fields }); },
		debug: () => {},
	};
}

function sqsEventFrom(message: Published, receiveCount = 1): SQSEvent {
	return {
		Records: [{
			messageId: `${message.detailType}-${receiveCount}`,
			receiptHandle: "receipt",
			body: message.body,
			attributes: { ApproximateReceiveCount: String(receiveCount), SentTimestamp: "1620000000000", SenderId: "TESTID", ApproximateFirstReceiveTimestamp: "1620000000001" },
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: `arn:aws:sqs:ap-southeast-2:123456789:${message.detailType}`,
			awsRegion: "ap-southeast-2",
		}],
	};
}

function messageOf(event: { detailType: string; detailSchema: { parse: (detail: unknown) => unknown } }, detail: unknown): Published {
	return { detailType: event.detailType, body: JSON.stringify({ detail: event.detailSchema.parse(detail) }) };
}

function streamResetFetches(options: { captureHtml?: string; primaryError?: Error }) {
	const fetch: typeof globalThis.fetch = async () => {
		throw options.primaryError ?? new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { name: "SocketError", code: "UND_ERR_SOCKET" }) });
	};
	return {
		fetch,
		fetchH2: async () => {
			throw Object.assign(new Error("Protocol error"), { code: "ERR_HTTP2_ERROR" });
		},
		fetchCurl: async (url: string) => {
			if (url === CAPTURE && options.captureHtml !== undefined) {
				return new Response(options.captureHtml, { status: 200, headers: { "content-type": "text/html" } });
			}
			throw new CurlFetchFailure({
				url,
				error: Object.assign(new Error("curl: (92) HTTP/2 stream 1 was not closed cleanly: PROTOCOL_ERROR (err 1)"), { code: 92 }),
			});
		},
	};
}

function pipeline(options: {
	render: (egress: BrowserEgress) => RenderOutcome;
	chrome?: RenderOutcome;
	captureHtml?: string;
	primaryError?: Error;
	failPublishOf?: string;
	paidFetchSucceeds?: boolean;
}) {
	const published: Published[] = [];
	const logs: LogLine[] = [];
	const logger = capturingLogger(logs);
	const transitions: Array<{ transition: unknown; input: unknown }> = [];
	const stages: string[] = [];
	const navigations: Array<BrowserEgress["kind"] | "chrome"> = [];
	const meteredClaims: string[] = [];
	const publishEvent: PublishEvent = async (event, detail) => {
		if (event.detailType === options.failPublishOf) throw new Error(`EventBridge refused ${event.detailType}`);
		published.push({ detailType: event.detailType, body: JSON.stringify({ detail: event.detailSchema.parse(detail) }) });
	};
	const transitionAndPersist: TransitionAndPersist = async (transition, params) => {
		transitions.push({ transition, input: params.input });
	};
	const crawlArticle = initCrawlArticle({
		now: () => 0,
		rejectDocumentLandingPage,
		crawlFetch: initCrawlFetch({
			...streamResetFetches({ captureHtml: options.captureHtml, primaryError: options.primaryError }),
			personas: [{ name: "reader", headers: { "user-agent": "reader" } }],
			isBlocked: () => false,
			logInfo: (line) => { logs.push({ level: "info", message: line, fields: undefined }); },
			resolve: (_hostname, _options, callback) => callback(null, [{ address: "93.184.216.34", family: 4 }]),
			egress: { kind: "direct" },
		}),
		siteRules: [],
		logError: (message) => { logs.push({ level: "error", message, fields: undefined }); },
		logWarn: (message) => { logs.push({ level: "warn", message, fields: undefined }); },
		logInfo: (message) => { logs.push({ level: "info", message, fields: undefined }); },
		logThumbnailNotDelivered: () => {},
	});
	const finalizeArticle: FinalizeArticle = async ({ html }) =>
		html === UNREADABLE_HTML
			? { ok: false, reason: "empty document" }
			: {
				ok: true,
				article: { html: ARTICLE_HTML, metadata: { title: "How to be a better listener", siteName: "publisher.example", excerpt: "Listening well", wordCount: 200, estimatedReadTime: 1 } },
			};
	const stored: string[] = [];
	const shared = {
		crawlAndFinalizeArticle: initCrawlAndFinalizeArticle({ crawlArticle, finalizeArticle }),
		emitSimpleCrawlUnsupported: initEmitSimpleCrawlUnsupported({ publishEvent }),
		stagePdf: async () => { throw new Error("stagePdf invoked unexpectedly"); },
		putTierSource: (async (source) => { stored.push(source.url); return source.metadata; }) satisfies PutTierSource,
		updateFetchTimestamp: async () => {},
		transitionAndPersist,
		markCrawlStage: async ({ stage }: { stage: string }) => { stages.push(stage); },
		adoptCanonicalIdentity: async () => {},
		isSiteRuleUrl: () => false,
		publishEvent,
		now: NOW,
		logger,
		logParseError: () => {},
		logCrawlOutcome: () => {},
		readTierSnapshot: async () => ({ tier0Status: "not_attempted" as const, tier1Status: "not_attempted" as const, pickedTier: "none" as const }),
		resolveOriginalUrl: async (url: string) => url,
		verifyWrapperSource: async ({ articleUrl, sourceUrl }: { articleUrl: string; sourceUrl: string }) => ({ originalUrl: articleUrl, sourceUrl }),
		prepareArticleIdentity: async (url: string) => ({ status: "resolved" as const, url, originalUrl: url }),
	};
	const save = initSaveLinkCommandHandler({ ...shared, delay: async () => {} });
	const recrawl = initRecrawlLinkInitiatedHandler({ ...shared, findContentSourceUrl: async () => undefined });
	const policy = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent, logger });
	const ledger = initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: NOW });
	const render = initRenderCrawlHandler({
		...shared,
		findAdoptedFetchUrl: async () => undefined,
		crawlArticle,
		proxiedCrawlArticle: async () => {
			assert(options.paidFetchSucceeds, "this route should not fetch through a paid leg");
			return { status: "fetched", html: ARTICLE_HTML, bodyHash: "paid-crawl-body", finalUrl: ARTICLE, httpStatus: 200, thumbnailUrl: undefined };
		},
		finalizeArticle,
		stagePdf: async () => {
			throw new Error("this route stages no PDF");
		},
		consumeRenderCrawlBudget: async () => ({ allowed: true, consumed: true }),
		claimMeteredLeg: async (claim) => {
			meteredClaims.push(claim.leg);
			return ledger.claimMeteredLeg(claim);
		},
		settleMeteredLeg: ledger.settleMeteredLeg,
		releaseMeteredLeg: ledger.releaseMeteredLeg,
		renderPage: async ({ egress }) => {
			navigations.push(egress.kind);
			return options.render(egress);
		},
		renderInChrome: async ({ egress }) => {
			assert.equal(egress.kind, "direct");
			navigations.push("chrome");
			return options.chrome ?? navigationFailed();
		},
		residentialEgress: () => ({ kind: "residential", proxy: { server: "http://residential.example-egress.test:1", username: "u", password: "p" } }),
		webUnlockerEgress: { kind: "web-unlocker", proxy: { server: "http://unlocker.example-egress.test:1", username: "u", password: "p" } },
		reportProxiedRenderAttempt: () => {},
	});
	const deliver = async (handler: typeof save, message: Published, receiveCount = 1) =>
		handler(sqsEventFrom(message, receiveCount), { ...buildLambdaContext(), getRemainingTimeInMillis: () => 900_000 }, () => {});
	const all = (detailType: string) => published.filter((message) => message.detailType === detailType);
	const detailOf = (message: Published) => JSON.parse(message.body).detail;
	return { published, logs, transitions, stages, navigations, meteredClaims, stored, save, recrawl, policy, render, deliver, all, detailOf };
}

const rendered = (html: string): RenderOutcome => ({ kind: "rendered", html, finalUrl: ARTICLE, httpStatus: 200, requests: NO_REQUESTS, resourceHosts: PUBLISHER_HOSTS, botChecks: { met: 0, pressed: 0 } });
const readable = (): RenderOutcome => rendered(ARTICLE_HTML);
const navigationFailed = (): RenderOutcome => ({ kind: "failed", detail: "net::ERR_HTTP2_PROTOCOL_ERROR", requests: NO_REQUESTS, resourceHosts: PUBLISHER_HOSTS, botChecks: { met: 0, pressed: 0 } });

const saveMessage = (captureUrl?: string) => messageOf(SaveLinkCommand, { url: ARTICLE, saveAttemptId: SAVE_ATTEMPT, userId: READER, ...(captureUrl ? { captureUrl } : {}) });
const recrawlMessage = () => messageOf(RecrawlLinkInitiatedEvent, { url: ARTICLE, saveAttemptId: SAVE_ATTEMPT, requester: { kind: "reader", userId: READER } });

describe.each([
	{ entry: "save", trigger: "save", message: () => saveMessage(), handler: "save" as const, extracted: TierContentExtractedEvent.detailType, failedTransitions: [markCrawlFailed] },
	{ entry: "recrawl", trigger: "recrawl", message: recrawlMessage, handler: "recrawl" as const, extracted: RecrawlContentExtractedEvent.detailType, failedTransitions: [markCrawlFailed, markCrawlExhausted] },
])("a $entry whose direct ladder ends in curl exit 92 after a generic primary failure", ({ trigger, message, handler, extracted, failedTransitions }) => {
	it("queues one direct browser command for the same attempt, leaves the row pending and logs no fleet ERROR", async () => {
		const run = pipeline({ render: readable });

		const response = await run.deliver(run[handler], message());

		assert.deepEqual(response, { batchItemFailures: [] });
		assert.deepEqual(run.transitions, []);
		assert.deepEqual(run.stages, ["crawl-fetching", "comprehensive-fetching"]);
		const handoffs = run.all(SimpleCrawlUnsupportedEvent.detailType).map(run.detailOf);
		assert.deepEqual(handoffs.map(({ unsupportedReason, saveAttemptId }) => ({ unsupportedReason, saveAttemptId })), [
			{ unsupportedReason: "http2-stream-reset", saveAttemptId: SAVE_ATTEMPT },
		]);
		await run.deliver(run.policy, run.all(SimpleCrawlUnsupportedEvent.detailType)[0]);
		const commands = run.all(RenderCrawlCommand.detailType).map(run.detailOf);
		assert.deepEqual(commands.map(({ unsupportedReason, saveAttemptId, trigger: commandTrigger }) => ({ unsupportedReason, saveAttemptId, trigger: commandTrigger })), [
			{ unsupportedReason: "http2-stream-reset", saveAttemptId: SAVE_ATTEMPT, trigger },
		]);
		assert.deepEqual(run.logs.filter((line) => line.level === "error"), []);
		const warned = run.logs.filter((line) => line.level === "warn").map((line) => JSON.parse(line.message));
		assert.deepEqual(warned.map(({ event, reason, legs }) => ({ event, reason, legs: legs.map(({ leg, code, causeCode, curlExitCode }: Record<string, unknown>) => ({ leg, code, causeCode, curlExitCode })) })), [{
			event: "crawl-fetch-failed",
			reason: "http2-stream-reset",
			legs: [
				{ leg: "primary", code: undefined, causeCode: "UND_ERR_SOCKET", curlExitCode: undefined },
				{ leg: "h2", code: "ERR_HTTP2_ERROR", causeCode: undefined, curlExitCode: undefined },
				{ leg: "curl", code: undefined, causeCode: undefined, curlExitCode: 92 },
			],
		}]);
		const handoffLog = run.logs.find((line) => line.level === "info" && line.message.endsWith("tier-1 handed off to browser render"));
		assert(handoffLog, "the handoff is logged once publication succeeded");
		expect(handoffLog.fields).toEqual(expect.objectContaining({ url: ARTICLE, saveAttemptId: SAVE_ATTEMPT, trigger, unsupportedReason: "http2-stream-reset" }));
	});

	it("commits the readable direct render for the same attempt without a proxied or paid leg", async () => {
		const run = pipeline({ render: readable });
		await run.deliver(run[handler], message());
		await run.deliver(run.policy, run.all(SimpleCrawlUnsupportedEvent.detailType)[0]);

		const response = await run.deliver(run.render, run.all(RenderCrawlCommand.detailType)[0]);

		assert.deepEqual(response, { batchItemFailures: [] });
		assert.deepEqual(run.navigations, ["direct"]);
		assert.deepEqual(run.meteredClaims, []);
		assert.deepEqual(run.stored, [ARTICLE]);
		assert.deepEqual(run.all(extracted).map(run.detailOf).map(({ saveAttemptId }) => saveAttemptId), [SAVE_ATTEMPT]);
		assert.deepEqual(run.transitions, []);
	});

	it("commits the page Chrome opens after the headless browser failed, still without a paid leg", async () => {
		const run = pipeline({ render: navigationFailed, chrome: readable() });
		await run.deliver(run[handler], message());
		await run.deliver(run.policy, run.all(SimpleCrawlUnsupportedEvent.detailType)[0]);

		await run.deliver(run.render, run.all(RenderCrawlCommand.detailType)[0]);

		assert.deepEqual(run.navigations, ["direct", "chrome"]);
		assert.deepEqual(run.meteredClaims, []);
		assert.deepEqual(run.stored, [ARTICLE]);
		assert.deepEqual(run.transitions, []);
	});

	it("marks the attempt exhausted when neither browser opens the page and nothing else was stored", async () => {
		const run = pipeline({ render: navigationFailed });
		await run.deliver(run[handler], message());
		await run.deliver(run.policy, run.all(SimpleCrawlUnsupportedEvent.detailType)[0]);

		await run.deliver(run.render, run.all(RenderCrawlCommand.detailType)[0]);

		assert.deepEqual(run.navigations, ["direct", "chrome"]);
		assert.deepEqual(run.meteredClaims, []);
		expect(run.transitions.map(({ transition, input }) => ({ exhausted: transition === markCrawlExhausted, input }))).toEqual([
			{ exhausted: true, input: expect.objectContaining({ saveAttemptId: SAVE_ATTEMPT }) },
		]);
	});

	it.each([true, false])("keeps the existing blocked fallback when direct rendering succeeds=%s", async (directSucceeds) => {
		const run = pipeline({
			render: directSucceeds ? readable : navigationFailed,
			primaryError: Object.assign(new Error("primary transport timed out"), { name: "TimeoutError" }),
			paidFetchSucceeds: !directSucceeds,
		});
		await run.deliver(run[handler], message());
		const [handoff] = run.all(SimpleCrawlUnsupportedEvent.detailType);
		assert.equal(run.detailOf(handoff).unsupportedReason, "blocked");

		await run.deliver(run.policy, handoff);
		const [command] = run.all(RenderCrawlCommand.detailType);
		assert.equal(run.detailOf(command).unsupportedReason, "blocked");
		const response = await run.deliver(run.render, command);

		assert.deepEqual(response, { batchItemFailures: [] });
		assert.deepEqual(run.navigations, ["direct"]);
		assert.deepEqual(run.meteredClaims, directSucceeds ? [] : ["render-web-unlocker-fetch"]);
		assert.deepEqual(run.all(extracted).map(run.detailOf).map(({ saveAttemptId }) => saveAttemptId), [SAVE_ATTEMPT]);
		assert.deepEqual(run.transitions, []);
	});

	it("records a parse failure when the direct-only browser returns unreadable HTML", async () => {
		const run = pipeline({ render: () => rendered(UNREADABLE_HTML) });
		await run.deliver(run[handler], message());
		await run.deliver(run.policy, run.all(SimpleCrawlUnsupportedEvent.detailType)[0]);

		await run.deliver(run.render, run.all(RenderCrawlCommand.detailType)[0]);

		assert.deepEqual(run.meteredClaims, []);
		assert.deepEqual(run.transitions.map(({ transition }) => transition), [markCrawlFailed]);
		expect(run.transitions[0].input).toEqual(expect.objectContaining({ saveAttemptId: SAVE_ATTEMPT, reason: expect.objectContaining({ kind: "parse-error" }) }));
	});

	it("keeps the same attempt and opens no paid leg when the handoff is delivered twice", async () => {
		const run = pipeline({ render: readable });
		await run.deliver(run[handler], message());
		const handoff = run.all(SimpleCrawlUnsupportedEvent.detailType)[0];
		await run.deliver(run.policy, handoff, 1);
		await run.deliver(run.policy, handoff, 2);
		const [first, duplicate] = run.all(RenderCrawlCommand.detailType);

		assert.equal(duplicate.body, first.body);
		await run.deliver(run.render, first, 1);
		await run.deliver(run.render, duplicate, 2);

		assert.deepEqual(run.meteredClaims, []);
		assert.deepEqual(new Set(run.all(extracted).map(run.detailOf).map(({ saveAttemptId }) => saveAttemptId)), new Set([SAVE_ATTEMPT]));
		assert.deepEqual(run.transitions, []);
	});

	it("keeps today's failure route when an unrelated application error preceded curl exit 92", async () => {
		const run = pipeline({ render: readable, primaryError: new RangeError("Invalid array length") });

		await run.deliver(run[handler], message());

		assert.deepEqual(run.all(SimpleCrawlUnsupportedEvent.detailType), []);
		assert.deepEqual(run.transitions.map(({ transition }) => transition), failedTransitions);
		assert.deepEqual(run.logs.filter((line) => line.level === "error").map((line) => line.message), [`[CrawlArticle] Network error for ${ARTICLE}`]);
	});

	it("fails the record at ERROR and leaves the row pending when the handoff cannot be published", async () => {
		const run = pipeline({ render: readable, failPublishOf: SimpleCrawlUnsupportedEvent.detailType });

		const response = await run.deliver(run[handler], message());

		assert.equal(response?.batchItemFailures.length, 1);
		assert.deepEqual(run.transitions, []);
		assert.deepEqual(run.all(SimpleCrawlUnsupportedEvent.detailType), []);
		assert.deepEqual(run.logs.filter((line) => line.level === "error").map((line) => line.message), [`[${handler === "save" ? "SaveLinkCommand" : "RecrawlLinkInitiated"}] record failed`]);
		assert.equal(run.logs.some((line) => line.message.endsWith("tier-1 handed off to browser render")), false);
	});
});

describe("a save with a stored capture whose live fetch ends in curl exit 92", () => {
	it("offers the stored capture to selection alongside an unreadable direct render", async () => {
		const run = pipeline({ render: () => rendered(UNREADABLE_HTML), captureHtml: ARTICLE_HTML });
		await run.deliver(run.save, saveMessage(CAPTURE));
		await run.deliver(run.policy, run.all(SimpleCrawlUnsupportedEvent.detailType)[0]);

		await run.deliver(run.render, run.all(RenderCrawlCommand.detailType)[0]);

		assert.deepEqual(run.meteredClaims, []);
		assert.deepEqual(run.transitions, []);
		const [event] = run.all(TierContentExtractedEvent.detailType).map(run.detailOf);
		assert.equal(event.saveAttemptId, SAVE_ATTEMPT);
		assert.deepEqual(event.candidates.map(({ tier }: { tier: string }) => tier).sort(), ["tier-1", "tier-2"]);
	});

	it("carries the stored candidate to the browsers and keeps it when both fail", async () => {
		const run = pipeline({ render: navigationFailed, captureHtml: ARTICLE_HTML });
		await run.deliver(run.save, saveMessage(CAPTURE));
		await run.deliver(run.policy, run.all(SimpleCrawlUnsupportedEvent.detailType)[0]);
		const [command] = run.all(RenderCrawlCommand.detailType).map(run.detailOf);
		assert.deepEqual(command.candidates.map(({ tier }: { tier: string }) => tier), ["tier-2"]);
		assert(run.logs.some((line) => line.level === "info" && line.message === "[SaveLinkCommand] tier-1 handed off to browser render"));

		await run.deliver(run.render, run.all(RenderCrawlCommand.detailType)[0]);

		assert.deepEqual(run.navigations, ["direct", "chrome"]);
		assert.deepEqual(run.meteredClaims, []);
		assert.deepEqual(run.transitions, []);
		assert.deepEqual(run.all(TierContentExtractedEvent.detailType).map(run.detailOf).map(({ saveAttemptId, candidates }) => ({ saveAttemptId, candidates })), [
			{ saveAttemptId: SAVE_ATTEMPT, candidates: command.candidates },
		]);
		assert.deepEqual(run.logs.filter((line) => line.level === "error"), []);
	});
});

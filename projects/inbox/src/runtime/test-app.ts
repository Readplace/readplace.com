import { initInMemoryIsAccountLive } from "@packages/test-fixtures/providers/auth";
import { initSaveInboxLinkWithEvents } from "./providers/save-inbox-link";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { Express } from "express";
import request from "supertest";
import type { UserId } from "@packages/domain/user";
import { Logger, noopLogger } from "@packages/logger";
import { initFindSavedArticleForLink } from "@packages/article-store";
import type { ReadlistFitOverriddenLogLine } from "@packages/domain/readlist";
import { LinkQueuedEvent, SubmitLinkCommand, type FileArticleIntoReadlistDetail, type RunSavedLinksJobDetail } from "@packages/infra-components";
import { initReplaySaveIdentity, initResolveCanonicalIdentity } from "@packages/save-article";
import type { AnalyticsEvent } from "@packages/web-analytics";
import type {
	AuthBundle,
	RunningServer,
	SubscriptionProvidersBundle,
	TestAppFixture,
} from "@packages/web-test-harness";
import { useTestServer as useServerForFixture } from "@packages/web-test-harness";
import { initResolveLogin, SESSION_COOKIE_NAME } from "@packages/web-session";
import { createInboxApp } from "./app";
import { initFindSavedTrackerDestination } from "./domain/inbox/find-saved-tracker-destination";
import { initInMemoryRemovedLinks } from "@packages/test-fixtures/providers/article-store";

export interface AnalyticsBundle {
	logger: Logger.Typed<AnalyticsEvent>;
	events: AnalyticsEvent[];
}

export interface TestAppResult {
	app: Express;
	analytics: AnalyticsBundle;
	auth: AuthBundle;
	subscriptionProviders: SubscriptionProvidersBundle;
	submittedLinks: Array<{ userId: string; url: string; readlist: string }>;
	filedArticles: FileArticleIntoReadlistDetail[];
	dequeuedLinks: Array<{ url: string; userId: UserId }>;
	fitChoiceLines: ReadlistFitOverriddenLogLine[];
	crawlPreviews: Parameters<Parameters<typeof createInboxApp>[1]["publishCrawlPreview"]>[0][];
	savedLinkTriages: Parameters<Parameters<typeof createInboxApp>[1]["publishSavedLinkTriaged"]>[0][];
	savedDestinationLookups: string[];
	savedLinksJobCommands: RunSavedLinksJobDetail[];
}

/** Fixed CDN origin the test app pins into the email iframe's CSP, exported so
 * route tests assert the exact policy the app would emit. */
export const TEST_IMAGES_CDN_BASE_URL = "https://cdn.test.readplace.com";

/** `overrides` lets a test swap a single dependency without rebuilding the whole
 * fixture. */
export function createInboxTestApp(
	fixture: TestAppFixture,
	overrides?: {
		publishSubmitLink?: (input: { userId: string; url: string }) => Promise<void>;
		publishRunSavedLinksJob?: (detail: RunSavedLinksJobDetail) => Promise<void>;
	},
): TestAppResult {
	const resolveLogin = initResolveLogin({
		getSessionUserId: fixture.auth.getSessionUserId,
		logger: Logger.from({
			...noopLogger,
			error: (...args) => fixture.shared.logError(String(args[0])),
		}),
	});
	const submittedLinks: Array<{ userId: string; url: string; readlist: string }> = [];
	const filedArticles: FileArticleIntoReadlistDetail[] = [];
	const dequeuedLinks: Array<{ url: string; userId: UserId }> = [];
	const fitChoiceLines: ReadlistFitOverriddenLogLine[] = [];
	const crawlPreviews: TestAppResult["crawlPreviews"] = [];
	const savedLinkTriages: TestAppResult["savedLinkTriages"] = [];
	const savedDestinationLookups: string[] = [];
	const findSavedTrackerDestination = initFindSavedTrackerDestination({
		findIdentityRow: fixture.articleStore.findIdentityRow,
	});
	const captureFitChoice = (line: ReadlistFitOverriddenLogLine) => {
		fitChoiceLines.push(line);
	};
	const analyticsEvents: AnalyticsEvent[] = [];
	const captureAnalytics = (event: AnalyticsEvent) => {
		analyticsEvents.push(event);
	};
	const analytics: AnalyticsBundle = {
		logger: {
			info: captureAnalytics,
			error: captureAnalytics,
			warn: captureAnalytics,
			debug: captureAnalytics,
		},
		events: analyticsEvents,
	};
	const savedLinksJobCommands: RunSavedLinksJobDetail[] = [];
	const { hasNewsletterLink } = initInMemoryRemovedLinks({
		readNewsletterLinkRows: fixture.articleStore.readNewsletterLinkRows,
		listAllUserHighlights: fixture.highlights.listAllUserHighlights,
	});
	const app = createInboxApp(
		{
			inboxAddressDomain: fixture.inboxAddress.inboxAddressDomain,
			imagesCdnBaseUrl: TEST_IMAGES_CDN_BASE_URL,
		},
		{
			resolveLogin,
			findUserById: fixture.auth.findUserById,
			markSessionEmailVerified: fixture.auth.markSessionEmailVerified,
			findSubscriptionByUserId: fixture.subscriptionProviders.findByUserId,
			inboxAddressStore: fixture.inboxAddress.inboxAddressStore,
			inboxEmailStore: fixture.inboxEmail.inboxEmailStore,
			inboxEmailLinkStore: fixture.inboxEmail.inboxEmailLinkStore,
			inboxSavedLinkStore: fixture.inboxEmail.inboxSavedLinkStore,
			readEmailContent: fixture.inboxEmail.readEmailContent,
			saveInboxLink: initSaveInboxLinkWithEvents({
				isAccountLive: initInMemoryIsAccountLive({ findUserById: fixture.auth.findUserById }),
				store: fixture.articleStore,
				findIdentityRow: fixture.articleStore.findIdentityRow,
				logger: noopLogger,
				publishEvent: async (event, detail) => {
					if (event.detailType === LinkQueuedEvent.detailType) {
						await fixture.events.publishLinkQueued(LinkQueuedEvent.detailSchema.parse(detail));
						return;
					}
					assert.equal(event.detailType, SubmitLinkCommand.detailType);
					const submitted = SubmitLinkCommand.detailSchema.parse(detail);
					assert("userId" in submitted);
					const { userId, url, readlist, provenance, personalPickAt, saveTrigger } = submitted;
					const input = { userId, url, readlist, provenance, personalPickAt, saveTrigger };
					submittedLinks.push(input);
					await overrides?.publishSubmitLink?.(input);
				},
			}),
			publishFileArticleIntoReadlist: async (detail) => {
				filedArticles.push(detail);
			},
			publishLinkDequeued: async (input) => {
				dequeuedLinks.push(input);
			},
			publishCrawlPreview: async (input) => {
				crawlPreviews.push(input);
			},
			publishSavedLinkTriaged: async (input) => {
				savedLinkTriages.push(input);
			},
			findSavedTrackerDestination: async (url) => {
				savedDestinationLookups.push(url);
				return findSavedTrackerDestination(url);
			},
			findQueueRowKeys: fixture.articleStore.findQueueRowKeys,
			findSavedArticleForLink: initFindSavedArticleForLink({
				replaySaveIdentity: initReplaySaveIdentity({ findIdentityRow: fixture.articleStore.findIdentityRow }),
				resolveCanonicalIdentity: initResolveCanonicalIdentity({
					findIdentityRow: fixture.articleStore.findIdentityRow,
				}),
				findArticleById: fixture.articleStore.findArticleById,
			}),
			listReadlistFitOverrides: fixture.articleStore.listReadlistFitOverrides,
			recordReadlistFitOverride: fixture.articleStore.recordReadlistFitOverride,
			deleteReadlistFitOverride: fixture.articleStore.deleteReadlistFitOverride,
			deleteReadlistArticleByUrl: fixture.articleStore.deleteReadlistArticleByUrl,
			listUserSavesForUrl: fixture.articleStore.listUserSavesForUrl,
			fitChoiceLog: {
				info: captureFitChoice,
				error: captureFitChoice,
				warn: captureFitChoice,
				debug: captureFitChoice,
			},
			recordEngagementActivity: (input) => fixture.engagementStarter.recordEngagementActivity(input),
			logError: fixture.shared.logError,
			now: fixture.shared.now,
			analyticsLogger: analytics.logger,
			salt: "test-analytics-salt",
			generateVisitorId: () => "00000000-0000-4000-8000-000000000000",
			secureCookies: false,
			ownHost: new URL(fixture.shared.appOrigin).hostname,
			appOrigin: fixture.shared.appOrigin,
			edgeSecret: "test-edge-secret",
			hasNewsletterLink,
			hasHeldLinks: fixture.articleStore.hasHeldLinks,
			findSavedLinksJob: fixture.articleStore.findSavedLinksJob,
			requestSavedLinksJob: fixture.articleStore.requestSavedLinksJob,
			withdrawSavedLinksJob: fixture.articleStore.withdrawSavedLinksJob,
			publishRunSavedLinksJob:
				overrides?.publishRunSavedLinksJob ??
				(async (detail) => {
					savedLinksJobCommands.push(detail);
				}),
		},
	);
	return {
		app,
		analytics,
		auth: fixture.auth,
		subscriptionProviders: fixture.subscriptionProviders,
		submittedLinks,
		filedArticles,
		dequeuedLinks,
		fitChoiceLines,
		crawlPreviews,
		savedLinkTriages,
		savedDestinationLookups,
		savedLinksJobCommands,
	};
}

export interface TestAppHarness extends TestAppResult, RunningServer {}

export function useTestServer(overrides?: {
	publishSubmitLink?: (input: { userId: string; url: string }) => Promise<void>;
	publishRunSavedLinksJob?: (detail: RunSavedLinksJobDetail) => Promise<void>;
}): (fixture: TestAppFixture) => TestAppHarness {
	return useServerForFixture((fixture) => createInboxTestApp(fixture, overrides));
}

/** Logs a fresh user in without a /login route: this deployable never mounts
 * one (hutch owns it on the same origin), so the harness mints the session
 * directly and seeds the cookie into the agent's jar — the same cookie a hutch
 * login would have set. The session carries the user's real (unverified)
 * standing, mirroring what hutch stores at login, so verification gates behave
 * exactly as they would after a production sign-in. */
export async function loginAgent(
	server: Server,
	auth: Pick<AuthBundle, "createUser" | "createSession">,
): Promise<ReturnType<typeof request.agent>> {
	const created = await auth.createUser({
		email: "test@example.com",
		password: "password123",
	});
	assert(created.ok, "loginAgent must create a fresh user");
	const sessionId = await auth.createSession({
		userId: created.userId,
		emailVerified: false,
	});
	const agent = request.agent(server);
	// supertest addresses the wrapped server as http://127.0.0.1:<port>, so the
	// cookie is pinned to that host for the jar's domain match.
	agent.jar.setCookie(`${SESSION_COOKIE_NAME}=${sessionId}; Path=/`, "127.0.0.1", "/");
	return agent;
}

import request from "supertest";
import { ANONYMOUS_VIEWER } from "@packages/domain/article";
import { GoogleIdSchema } from "@packages/test-fixtures/providers/google-auth";
import { createTestApp, useTestServer } from "./test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";

const useApp = useTestServer();

describe("createTestApp + createDefaultTestAppFixture", () => {
	it("produces a working app with default in-memory dependencies", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(server).get("/");

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
	});

	it("exposes back-compat handles so tests can drive state directly", async () => {
		const result = createTestApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		expect(typeof result.auth.createUser).toBe("function");
		expect(typeof result.articleStore.writeContent).toBe("function");
		expect(typeof result.articleStore.writeMetadata).toBe("function");
		expect(typeof result.articleCrawl.markCrawlReady).toBe("function");
		expect(typeof result.articleCrawl.markCrawlFailed).toBe("function");
		expect(typeof result.oauthModel.getClient).toBe("function");
		expect(typeof result.email.getSentEmails).toBe("function");
		expect(typeof result.emailVerification.createVerificationToken).toBe("function");
		expect(typeof result.passwordReset.createPasswordResetToken).toBe("function");

		expect(
			await result.articleStore.readArticleContent({ url: "https://example.com/article", viewer: ANONYMOUS_VIEWER }),
		).toEqual({ kind: "missing" });
	});

	it("requires the caller to declare a full google bundle when wiring Google auth", () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const result = createTestApp({
			auth: fixture.auth,
			articleStore: fixture.articleStore,
			articleCrawl: fixture.articleCrawl,
			parser: fixture.parser,
			events: fixture.events,
			publishedQueueEntryCreated: fixture.publishedQueueEntryCreated,
			publishedComputeRelatedPasses: fixture.publishedComputeRelatedPasses,
			resolutionOnView: fixture.resolutionOnView,
			recrawlEmailIssueLinks: fixture.recrawlEmailIssueLinks,
			checkUnreadSaves: fixture.checkUnreadSaves,
			publishedComputeRelatedPastReads: fixture.publishedComputeRelatedPastReads,
			pendingHtml: fixture.pendingHtml,
			pendingPdf: fixture.pendingPdf,
			pendingUpload: fixture.pendingUpload,
			summary: fixture.summary,
			relatedArticles: fixture.relatedArticles,
			pastReads: fixture.pastReads,
			freshness: fixture.freshness,
			oauth: fixture.oauth,
			email: fixture.email,
			emailVerification: fixture.emailVerification,
			passwordReset: fixture.passwordReset,
			browserHandoff: fixture.browserHandoff,
			rateLimit: fixture.rateLimit,
			wrapperTarget: fixture.wrapperTarget,
			submitLink: fixture.submitLink,
			onboardingSignals: fixture.onboardingSignals,
			engagementStarter: fixture.engagementStarter,
			google: {
				exchangeGoogleCode: async () => ({
					googleId: GoogleIdSchema.parse("google-sub"),
					email: "user@example.com",
					emailVerified: true,
				}),
				clientId: "test-google-client-id",
				clientSecret: "test-google-client-secret",
			},
			gmailIntegration: undefined,
			newsletterCatalog: fixture.newsletterCatalog,
			apple: fixture.apple,
			admin: fixture.admin,
			canaryReports: fixture.canaryReports,
			importSession: fixture.importSession,
			inboxAddress: fixture.inboxAddress,
			inboxEmail: fixture.inboxEmail,
			shared: fixture.shared,
			hostedCheckout: fixture.hostedCheckout,
			pendingSignup: fixture.pendingSignup,
			subscriptionProviders: fixture.subscriptionProviders,
			trialScheduler: fixture.trialScheduler,
			subscriptionBilling: fixture.subscriptionBilling,
			paymentMethods: fixture.paymentMethods,
			resolvePriceId: fixture.resolvePriceId,
			stripePublishableKey: fixture.stripePublishableKey,
			botDefense: fixture.botDefense,
			conversions: fixture.conversions,
			mediaUpload: fixture.mediaUpload,
			highlights: fixture.highlights,
			readingPlaces: fixture.readingPlaces,
		});

		expect(typeof result.app).toBe("function");
	});

	it("defaults google to undefined", () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);

		expect(fixture.google).toBeUndefined();
	});

	it("uses the default shared.appOrigin", () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);

		expect(fixture.shared.appOrigin).toBe("http://localhost:3000");
	});
});

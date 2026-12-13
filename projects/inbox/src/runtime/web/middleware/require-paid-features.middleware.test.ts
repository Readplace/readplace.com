import express, { type Request, type RequestHandler } from "express";
import request from "supertest";
import { useLoopbackServer } from "@packages/web-test-harness";
import { authenticatedUserIdFrom, type AuthenticatedUserId } from "@packages/domain/user";
import { initInMemorySubscriptionProviders } from "@packages/test-fixtures/providers/subscription-providers";
import { initGetEffectiveAccess } from "@packages/subscription-access";
import { initRequirePaidFeatures } from "./require-paid-features.middleware";

const serve = useLoopbackServer();

const TEST_USER_ID = authenticatedUserIdFrom("11112222333344445555666677778888");
const NOW = new Date("2026-05-23T12:00:00.000Z");
const ONE_DAY_MS = 86_400_000;

function buildApp(userId: AuthenticatedUserId, now: Date = NOW) {
	const providers = initInMemorySubscriptionProviders({ now: () => now });
	const requirePaidFeatures = initRequirePaidFeatures({
		getEffectiveAccess: initGetEffectiveAccess({
			findSubscriptionByUserId: providers.findByUserId,
			now: () => now,
		}),
	});

	const app = express();
	const attachUser: RequestHandler = (req: Request, _res, next) => {
		req.userId = userId;
		next();
	};
	app.post("/protected", attachUser, requirePaidFeatures, (_req, res) => {
		res.status(200).type("text/plain").send("ok");
	});
	return { app, providers };
}

describe("requirePaidFeatures middleware", () => {
	it("calls next() and allows a founding member (no subscription row) through", async () => {
		const { app } = buildApp(TEST_USER_ID);

		const response = await request(serve(app)).post("/protected").set("Accept", "text/html");

		expect(response.status).toBe(200);
		expect(response.text).toBe("ok");
	});

	it("allows an active paid subscriber through", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertActive({
			userId: TEST_USER_ID,
			subscriptionId: "sub_active",
			customerId: "cus_active",
		});

		const response = await request(serve(app)).post("/protected").set("Accept", "text/html");

		expect(response.status).toBe(200);
	});

	it("pending_cancellation inside the cancellation window still has paid features — the user paid for the rest of the period", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertActive({
			userId: TEST_USER_ID,
			subscriptionId: "sub_pc_future",
			customerId: "cus_pc_future",
		});
		await providers.markPendingCancellation({
			userId: TEST_USER_ID,
			cancellationEffectiveAt: new Date(NOW.getTime() + 5 * ONE_DAY_MS).toISOString(),
		});

		const response = await request(serve(app)).post("/protected").set("Accept", "text/html");

		expect(response.status).toBe(200);
		expect(response.text).toBe("ok");
	});

	it("pending_cancellation after the cancellation-effective-at instant moves to the free plan — the user's prepaid window has elapsed", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertActive({
			userId: TEST_USER_ID,
			subscriptionId: "sub_pc_past",
			customerId: "cus_pc_past",
		});
		await providers.markPendingCancellation({
			userId: TEST_USER_ID,
			cancellationEffectiveAt: new Date(NOW.getTime() - ONE_DAY_MS).toISOString(),
		});

		const response = await request(serve(app)).post("/protected").set("Accept", "text/html");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/account/plans");
	});

	it("allows a trial user inside the trial window through", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertTrialing({
			userId: TEST_USER_ID,
			trialEndsAt: new Date(NOW.getTime() + 7 * ONE_DAY_MS).toISOString(),
		});

		const response = await request(serve(app)).post("/protected").set("Accept", "text/html");

		expect(response.status).toBe(200);
	});

	it("redirects HTML clients to /account/plans when the trial has expired", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertTrialing({
			userId: TEST_USER_ID,
			trialEndsAt: new Date(NOW.getTime() - ONE_DAY_MS).toISOString(),
		});

		const response = await request(serve(app)).post("/protected").set("Accept", "text/html");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/account/plans");
	});

	it("redirects HTML clients to /account/plans when the subscription is cancelled", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertActive({
			userId: TEST_USER_ID,
			subscriptionId: "sub_cancelled",
			customerId: "cus_cancelled",
		});
		await providers.markCancelledByUserId({ userId: TEST_USER_ID });

		const response = await request(serve(app)).post("/protected").set("Accept", "text/html");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/account/plans");
	});

	it("tells a non-boosted htmx client to navigate rather than swapping /queue into the fragment it targeted", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertTrialing({
			userId: TEST_USER_ID,
			trialEndsAt: new Date(NOW.getTime() - ONE_DAY_MS).toISOString(),
		});

		const response = await request(serve(app))
			.post("/protected")
			.set("Accept", "text/html")
			.set("HX-Request", "true");

		expect(response.status).toBe(200);
		expect(response.headers["hx-redirect"]).toBe("/account/plans");
		expect(response.text).toBe("");
	});

	it("sends a reader in the apps to the not-included page, as a redirect and as an htmx navigation", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertTrialing({
			userId: TEST_USER_ID,
			trialEndsAt: new Date(NOW.getTime() - ONE_DAY_MS).toISOString(),
		});

		const redirect = await request(serve(app)).post("/protected?platform=android&shell=app").set("Accept", "text/html");
		const fragment = await request(serve(app))
			.post("/protected?platform=android&shell=app")
			.set("Accept", "text/html")
			.set("HX-Request", "true");

		expect(redirect.status).toBe(303);
		expect(redirect.headers.location).toBe("/account/not-included?platform=android&shell=app");
		expect(fragment.status).toBe(200);
		expect(fragment.headers["hx-redirect"]).toBe("/account/not-included?platform=android&shell=app");
	});

	it("leaves a boosted htmx client on the plain redirect, which boost already follows into <main>", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertTrialing({
			userId: TEST_USER_ID,
			trialEndsAt: new Date(NOW.getTime() - ONE_DAY_MS).toISOString(),
		});

		const response = await request(serve(app))
			.post("/protected")
			.set("Accept", "text/html")
			.set("HX-Request", "true")
			.set("HX-Boosted", "true");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/account/plans");
	});

	it("returns 402 JSON naming the paid-feature refusal to API clients that did not request html", async () => {
		const { app, providers } = buildApp(TEST_USER_ID);
		await providers.upsertActive({
			userId: TEST_USER_ID,
			subscriptionId: "sub_api_cancelled",
			customerId: "cus_api_cancelled",
		});
		await providers.markCancelledByUserId({ userId: TEST_USER_ID });

		const response = await request(serve(app))
			.post("/protected")
			.set("Accept", "application/vnd.siren+json");

		expect(response.status).toBe(402);
		expect(response.body).toEqual({ error: "paid_feature_refused" });
	});

});

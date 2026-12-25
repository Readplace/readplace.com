import assert from "node:assert/strict";
import request from "supertest";
import { createDefaultTestAppFixture, TEST_APP_ORIGIN } from "@packages/test-fixtures";
import {
	EDGE_SECRET_HEADER,
	VIEWER_COUNTRY_HEADER,
	VIEWER_HOST_HEADER,
	VIEWER_IP_HEADER,
} from "@packages/viewer-identity";
import { EPUB_FORM_STEPS } from "@packages/web-analytics";
import { useLoopbackServer } from "@packages/web-test-harness";
import type { MetaConversion } from "../../../../meta-conversions";
import { BROWSER_REQUEST_HEADERS, createTestApp, TEST_EDGE_SECRET, useTestServer } from "../../../../test-app";

const useApp = useTestServer();
const serve = useLoopbackServer();

const PAGE = "/article-to-epub";
const PATH = "/article-to-epub/form-step";
const GOOGLEBOT = "Googlebot/2.1 (+http://www.google.com/bot.html)";

function stepEvents(harness: { analytics: { events: Array<{ event: string }> } }): Array<{ event: string }> {
	return harness.analytics.events.filter((e) => e.event === "epub_form_step");
}

describe("POST /article-to-epub/form-step", () => {
	it("records each of the four steps as a row holding only the step and the visitor's id", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.shared.now = () => new Date("2026-12-25T10:00:00.000Z");
		const harness = useApp(fixture);
		const browser = request.agent(harness.server).set(BROWSER_REQUEST_HEADERS);

		for (const step of ["focus", "paste", "invalid", "submit"]) {
			const response = await browser.post(`${PATH}?step=${step}`);
			expect(response.status).toBe(204);
			expect(response.text).toBe("");
		}

		expect(harness.analytics.events).toEqual(
			["focus", "paste", "invalid", "submit"].map((step) => ({
				stream: "analytics",
				event: "epub_form_step",
				timestamp: "2026-12-25T10:00:00.000Z",
				step,
				visitor_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
			})),
		);
	});

	it("records the step under the same visitor id as the converter page view", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const browser = request.agent(harness.server).set(BROWSER_REQUEST_HEADERS);

		await browser.get(PAGE).expect(200);
		const pageview = harness.analytics.events.find((e) => e.event === "pageview");
		assert(pageview && "visitor_id" in pageview, "the converter page must record a page view");
		await browser.post(`${PATH}?step=focus`).expect(204);

		expect(stepEvents(harness)).toEqual([
			expect.objectContaining({ step: "focus", visitor_id: pageview.visitor_id }),
		]);
	});

	it("keeps a link sent beside the step, in the query or in a body, out of the row", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		await request(harness.server)
			.post(`${PATH}?step=paste&url=${encodeURIComponent("https://example.com/query-link")}`)
			.set(BROWSER_REQUEST_HEADERS)
			.type("form")
			.send({ url: "https://example.com/body-link", step: "submit" })
			.expect(204);

		const [row, ...others] = stepEvents(harness);
		assert(row, "the step must be recorded");
		expect(others).toEqual([]);
		expect(row).toEqual(expect.objectContaining({ step: "paste" }));
		expect(Object.keys(row).sort()).toEqual(["event", "step", "stream", "timestamp", "visitor_id"]);
		expect(JSON.stringify(harness.analytics.events)).not.toContain("example.com");
	});

	it("answers 204 and records nothing for a step it does not know", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		await request(harness.server).post(`${PATH}?step=scroll`).set(BROWSER_REQUEST_HEADERS).expect(204);

		expect(harness.analytics.events).toEqual([]);
	});

	it.each([PATH, `${PATH}?step=focus&step=paste`])(
		"answers 204 and records nothing when the step is missing or sent twice (%s)",
		async (path) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			await request(harness.server).post(path).set(BROWSER_REQUEST_HEADERS).expect(204);

			expect(harness.analytics.events).toEqual([]);
		},
	);

	it("records nothing for a report carrying a crawler's user-agent", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		await request(harness.server)
			.post(`${PATH}?step=focus`)
			.set({ ...BROWSER_REQUEST_HEADERS, "User-Agent": GOOGLEBOT })
			.expect(204);

		expect(stepEvents(harness)).toEqual([]);
	});

	it("records the same report once when a browser sends it", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		await request(harness.server).post(`${PATH}?step=focus`).set(BROWSER_REQUEST_HEADERS).expect(204);

		expect(stepEvents(harness)).toHaveLength(1);
	});

	it("sends nothing to Meta for a form step", async () => {
		const sent: MetaConversion[] = [];
		const harness = createTestApp(createDefaultTestAppFixture(TEST_APP_ORIGIN), {
			metaEpubEnrollment: {
				active: async () => true,
				enroll: async () => true,
				claim: async () => true,
				revoke: async () => {},
			},
			sendMetaConversion: async (event) => {
				sent.push(event);
			},
		});
		const browser = request.agent(serve(harness.app)).set({
			...BROWSER_REQUEST_HEADERS,
			[EDGE_SECRET_HEADER]: TEST_EDGE_SECRET,
			[VIEWER_COUNTRY_HEADER]: "AU",
			[VIEWER_HOST_HEADER]: new URL(TEST_APP_ORIGIN).hostname,
			[VIEWER_IP_HEADER]: "192.0.2.5",
			"Sec-Fetch-Site": "none",
		});
		const sameOrigin = { Origin: TEST_APP_ORIGIN, "HX-Request": "true", "Sec-Fetch-Site": "same-origin" };
		await browser.get(PAGE).expect(200);
		await browser.post("/article-to-epub/pageview").set(sameOrigin).expect(204);

		for (const step of EPUB_FORM_STEPS) {
			await browser.post(`${PATH}?step=${step}`).set(sameOrigin).expect(204);
		}

		expect(stepEvents(harness)).toHaveLength(EPUB_FORM_STEPS.length);
		expect(sent.map((event) => event.eventName)).toEqual(["PageView"]);
	});
});

import assert from "node:assert/strict";
import {
	BLOG_SITE_LOG_GROUP,
	GMAIL_FILTER_REWRITE_FAILED_EVENT,
	GMAIL_FILTER_REWRITE_FAILED_METRIC,
	GMAIL_FORWARDING_CONFIRM_FAILED_EVENT,
	GMAIL_FORWARDING_CONFIRM_FAILED_METRIC,
	GMAIL_METRIC_NAMESPACE,
	SAVE_LINK_LAMBDA_NAMES,
} from "@packages/infra-components";
import { campaignTag, HOMEPAGE_SPLIT } from "../web/experiments/homepage-split";
import { READLIST_PATH } from "../web/pages/readlist/readlist.url";
import { EPUB_DOWNLOAD_CONTENT } from "../web/shared/epub/epub-link";
import { ERRORS_LOG_GROUP, LAMBDA_NAMES, LOG_GROUPS, METRICS, QUEUE_DIGEST_EVENTS } from "./events";
import { ANALYTICS_EVENTS, SAVE_SURFACES, STREAMS } from "@packages/web-analytics";
import { buildAnalyticsDashboardBody } from "./analytics-dashboard";
import {
	ANALYTICS_LOG_GROUP,
	buildAdminDashboards,
	CONVERSION_EVENTS,
	ENGAGEMENT_EVENTS,
	type DashboardWidget,
	type ExcludedIdentities,
	LIFECYCLE_EMAIL_EVENTS,
	SUBSCRIPTION_EVENTS,
} from "@packages/dashboard-widgets";
import { ANALYTICS_METRIC_FILTERS, ANALYTICS_METRIC_NAMESPACE } from "./metric-filters";

const EXCLUDED_VISITOR_ID = "11111111-1111-4111-8111-111111111111";
const EXCLUDED_USER_ID = "22222222222222222222222222222222";

const ANY_STREAM_RE = /\bstream\s*=\s*"([a-z][a-z0-9_-]*)"/g;
const ANY_EVENT_RE = /\bevent\s*=\s*"([a-z][a-z0-9_]*)"/g;
const EVENT_IN_LIST_RE = /\bevent\s+in\s+\[([^\]]+)\]/g;

function buildBody(overrides: Partial<ExcludedIdentities> = {}) {
	return buildAnalyticsDashboardBody({
		region: "ap-southeast-2",
		hutchLogGroupName: LOG_GROUPS.hutchHandler,
		analyticsLogGroupName: ANALYTICS_LOG_GROUP,
		errorsLogGroupName: ERRORS_LOG_GROUP,
		excludedVisitorIds: overrides.excludedVisitorIds ?? [EXCLUDED_VISITOR_ID],
		excludedUserIds: overrides.excludedUserIds ?? [EXCLUDED_USER_ID],
	});
}

function widgetQueries(): string[] {
	return buildBody().widgets
		.map((w) => w.properties.query)
		.filter((q): q is string => typeof q === "string");
}

function collectMatches(re: RegExp, hay: string): string[] {
	const out: string[] = [];
	let m: RegExpExecArray | null;
	const r = new RegExp(re.source, re.flags);
	// biome-ignore lint/suspicious/noAssignInExpressions: standard exec loop
	while ((m = r.exec(hay)) !== null) {
		out.push(m[1]);
	}
	return out;
}

function collectReferencedStreams(): Set<string> {
	const found = new Set<string>();
	for (const q of widgetQueries()) {
		for (const name of collectMatches(ANY_STREAM_RE, q)) found.add(name);
	}
	return found;
}

function adminDashboardQueries(): string[] {
	const identities: ExcludedIdentities = { excludedVisitorIds: [EXCLUDED_VISITOR_ID], excludedUserIds: [EXCLUDED_USER_ID] };
	return Object.values(buildAdminDashboards())
		.flatMap((dashboard) => dashboard.widgets(identities))
		.map((spec) => spec.query);
}

function collectReferencedEvents(queries: readonly string[]): Set<string> {
	const found = new Set<string>();
	for (const q of queries) {
		for (const name of collectMatches(ANY_EVENT_RE, q)) found.add(name);
		for (const list of collectMatches(EVENT_IN_LIST_RE, q)) {
			for (const item of list.split(",")) {
				const trimmed = item.trim().replace(/^"|"$/g, "");
				if (trimmed) found.add(trimmed);
			}
		}
	}
	return found;
}

describe("buildAnalyticsDashboardBody — drift prevention", () => {
	it("emits 72 widgets (7 traffic+audience, 3 conversions, 3 imports+medium, 3 subscriptions, 2 view-funnel, 1 internal-clicks, 5 save-funnel, 1 summary-engagement, 2 audience-device, 1 errors, 3 homepage, 1 landing-path-signups, 1 arm-tier-signups, 2 page-depth, 1 blog-traffic, 2 signup-form, 2 checkout-funnel, 1 paid-conversions, 1 oauth-client-acquisition, 1 save-refusals, 2 public-reader-controls, 1 public-save-limit-funnel, 1 epub-downloads, 2 paid EPUB campaign, 5 queue-digest, 3 key-event-counters, 2 gmail-failure-counters, 1 gmail-failures-by-reason, 1 deepseek-cost, 1 checkout-by-source-and-offer, 1 activation-threshold, 1 trial-emails, 1 keep-offer, 3 highlights, 1 highlights-reanchored, 1 logged-out-highlights, 1 highlights-copied, 1 highlights-shared) — adding or dropping one without updating this count is a deliberate signal to review the dashboard's scope", () => {
		const body = buildBody();
		expect(body.widgets).toHaveLength(72);
	});

	it.each([
		{
			title: "Checkout by source and offer",
			layout: { x: 0, y: 334, width: 12, height: 8 },
			view: "table",
			clauses: [
				`filter stream = "${STREAMS.subscriptions}" and event in ["${SUBSCRIPTION_EVENTS.checkoutStarted}","${SUBSCRIPTION_EVENTS.checkoutCompleted}"]`,
				'| stats count_distinct(user_id) as users by event, coalesce(entry_source, "-") as source, coalesce(offer, "-") as offer_applied',
			],
		},
		{
			title: "Activation threshold by signup client",
			layout: { x: 12, y: 334, width: 12, height: 8 },
			view: "bar",
			clauses: [
				`filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.activationThresholdReached}"`,
				'| stats count_distinct(user_id) as users, avg(hours_since_signup) as avg_hours by coalesce(oauth_client_id, "web/email") as client',
			],
		},
		{
			title: "Trial emails sent per day by kind",
			layout: { x: 0, y: 342, width: 12, height: 8 },
			view: "timeSeries",
			clauses: [
				`filter stream = "${STREAMS.analytics}" and event = "${LIFECYCLE_EMAIL_EVENTS.sent}"`,
				"| stats count(*) as sends by bin(1d), kind",
			],
		},
		{
			title: "Keep offer shown vs clicked",
			layout: { x: 12, y: 342, width: 12, height: 8 },
			view: "table",
			clauses: [
				`filter stream = "${STREAMS.analytics}" and event in ["${ANALYTICS_EVENTS.keepOfferShown}","${ANALYTICS_EVENTS.keepOfferClicked}"]`,
				"| stats count_distinct(user_id) as users by event, surface",
			],
		},
	])("places $title at its slot in the band above the counter row, with its query", ({ title, layout, view, clauses }) => {
		const widget = buildBody().widgets.find((w) => w.properties.title === title);
		assert(widget, `the "${title}" widget must exist`);
		expect(widget).toMatchObject({ type: "log", ...layout, properties: { view } });
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query.startsWith(`SOURCE '${ANALYTICS_LOG_GROUP}' | `)).toBe(true);
		for (const clause of clauses) expect(query).toContain(clause);
	});

	it("counts EPUB visitor/article pairs after a public render or directly from the owner reader, by device, OS family and browser, preferring click labels over historical pageviews", () => {
		const widget = buildBody().widgets.find(
			({ properties }) => properties.title === "EPUB downloads by device / OS / browser (human-shaped)",
		);
		assert(widget, "the human-shaped EPUB downloads widget must exist");
		expect(widget).toMatchObject({
			type: "log", x: 0, y: 254, width: 12, height: 8,
			properties: { view: "table" },
		});
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(`event = "${ANALYTICS_EVENTS.click}" and utm_content = "${EPUB_DOWNLOAD_CONTENT}" and (utm_source = "reader" or utm_source = "view-article")`);
		expect(query).toContain(`event = "${ANALYTICS_EVENTS.viewOpened}"`);
		expect(query).toContain(`event = "${ANALYTICS_EVENTS.pageview}"`);
		expect(query).toContain("min(download_ms) as first_download_ms, min(view_ms) as first_view_ms");
		expect(query).toContain("sum(is_owner_download) as owner_clicks");
		expect(query).toContain("latest(click_device) as click_device_class, latest(click_browser) as click_browser_label");
		expect(query).toContain("latest(pageview_device) as pageview_device_class, latest(pageview_browser) as pageview_browser_label, latest(click_os) as click_os_family, latest(pageview_os) as pageview_os_family by visitor_id, path");
		expect(query).toContain("if(is_download = 1, os_family, no_os) as click_os");
		expect(query).toContain(`if(event = "${ANALYTICS_EVENTS.pageview}", os_family, no_os) as pageview_os`);
		expect(query).toContain("clicks > 0 and (owner_clicks > 0 or first_download_ms - first_view_ms > 1000)");
		expect(query).toContain('coalesce(click_device_class, pageview_device_class, "unclassified") as device');
		expect(query).toContain('coalesce(click_os_family, pageview_os_family, "unclassified") as os_label');
		expect(query).toContain('coalesce(click_browser_label, pageview_browser_label, "unclassified") as browser_label');
		expect(query).toContain('if(owner_clicks > 0, "reader", "view-article") as source');
		expect(query).toContain("stats count(*) as downloads, count_distinct(visitor_id) as downloaders by device, os_label, browser_label, source");
	});

	it("counts visitors shown the public save limit screen, who of them clicked each action, and who signed up after first seeing it", () => {
		const widget = buildBody().widgets.find(
			({ properties }) =>
				properties.title === "Public save limit: visitors shown the create-account screen, who clicked, and signups after it",
		);
		assert(widget, "the public save limit funnel widget must exist");
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(`if(event = "${ANALYTICS_EVENTS.viewCrawlLimited}", 1, 0) as is_seen`);
		expect(query).toContain(`if(event = "${ANALYTICS_EVENTS.click}" and utm_source = "view-crawl-limit" and utm_content = "signup", 1, 0) as is_signup_click`);
		expect(query).toContain(`if(event = "${ANALYTICS_EVENTS.click}" and utm_source = "view-crawl-limit" and utm_content = "login", 1, 0) as is_login_click`);
		expect(query).toContain('if(event = "user_created", toMillis(@timestamp), 0) as signup_ms');
		expect(query).toContain("| filter screens > 0");
		expect(query).toContain("count(*) as visitors_shown, sum(signup_clicks > 0) as visitors_clicked_create_account, sum(login_clicks > 0) as visitors_clicked_log_in, sum(last_signup_ms > first_seen_ms) as signups_after_screen");
	});

	describe("Queue digest widgets", () => {
		const QUEUE_DIGEST_TITLE_PREFIX = "Queue digest — ";

		function queueDigestWidgets(): DashboardWidget[] {
			return buildBody().widgets.filter(({ properties }) =>
				String(properties.title).startsWith(QUEUE_DIGEST_TITLE_PREFIX),
			);
		}

		function queueDigestQuery(title: string): string {
			const widget = queueDigestWidgets().find(({ properties }) => properties.title === title);
			assert(widget, `the "${title}" widget must exist`);
			const query = widget.properties.query;
			assert(typeof query === "string");
			return query;
		}

		it("lays one widget per digest metric out as a single block of rows, sends across the full width and the breakdowns paired beneath it", () => {
			expect(
				queueDigestWidgets().map(({ type, x, y, width, height, properties }) => ({
					type, x, y, width, height, title: properties.title, view: properties.view,
				})),
			).toEqual([
				{ type: "log", x: 0, y: 262, width: 24, height: 8, title: "Queue digest — sends per day by kind", view: "timeSeries" },
				{ type: "log", x: 0, y: 270, width: 12, height: 8, title: "Queue digest — skipped users by reason × tier", view: "table" },
				{ type: "log", x: 12, y: 270, width: 12, height: 8, title: "Queue digest — signed-in email clicks by source / link", view: "table" },
				{ type: "log", x: 0, y: 278, width: 12, height: 8, title: "Queue digest — plans page views by terms", view: "bar" },
				{ type: "log", x: 12, y: 278, width: 12, height: 8, title: "Queue digest — unsubscribes by method × email kind", view: "bar" },
			]);
		});

		it("references every event the digest's read-out depends on, so none of them can ship without a widget", () => {
			const queries = queueDigestWidgets().map(({ properties }) => String(properties.query));
			for (const event of [
				QUEUE_DIGEST_EVENTS.sent,
				QUEUE_DIGEST_EVENTS.skipped,
				ANALYTICS_EVENTS.emailClick,
				ANALYTICS_EVENTS.plansPageViewed,
				ANALYTICS_EVENTS.queueDigestUnsubscribed,
			]) {
				expect(queries.filter((q) => q.includes(`event = "${event}"`))).toHaveLength(1);
			}
		});

		it("prunes the owner, internal visitors and bots from every digest widget, and reads only the analytics stream", () => {
			const widgets = queueDigestWidgets();
			expect(widgets).toHaveLength(5);
			for (const { properties } of widgets) {
				const query = String(properties.query);
				expect(query.startsWith(`SOURCE '${ANALYTICS_LOG_GROUP}' | `)).toBe(true);
				expect(query).toContain(`| filter stream = "${STREAMS.analytics}" and event = "`);
				expect(query).toContain(`(user_id not in ["${EXCLUDED_USER_ID}"])`);
				expect(query).toContain(`(visitor_id not in ["${EXCLUDED_VISITOR_ID}"])`);
				expect(query).toContain('(device_class != "bot")');
			}
		});

		it("charts sends per day split by regular and pay kind", () => {
			const query = queueDigestQuery("Queue digest — sends per day by kind");
			expect(query).toContain(`event = "${QUEUE_DIGEST_EVENTS.sent}"`);
			expect(query).toContain("| stats count(*) as sends by bin(1d), kind");
		});

		it("counts skip reasons by distinct users rather than ticks, because a skipped user repeats on every tick", () => {
			const query = queueDigestQuery("Queue digest — skipped users by reason × tier");
			expect(query).toContain(`event = "${QUEUE_DIGEST_EVENTS.skipped}"`);
			expect(query).toContain("| stats count_distinct(user_id) as users, count(*) as ticks by reason, tier");
			expect(query).toContain("| sort users desc");
		});

		it("counts only signed-in email clicks, by the email that sent them and the link inside it", () => {
			const query = queueDigestQuery("Queue digest — signed-in email clicks by source / link");
			expect(query).toContain(`event = "${ANALYTICS_EVENTS.emailClick}" and is_authenticated = 1`);
			expect(query).toContain('coalesce(utm_source, "-") as source, coalesce(utm_content, "-") as link');
			expect(query).toContain("| stats count(*) as clicks, count_distinct(user_id) as users by source, link");
		});

		it("counts plans page views by the charge terms the page stated", () => {
			const query = queueDigestQuery("Queue digest — plans page views by terms");
			expect(query).toContain(`event = "${ANALYTICS_EVENTS.plansPageViewed}"`);
			expect(query).toContain("| stats count(*) as views, count_distinct(user_id) as users by terms");
		});

		it("counts unsubscribes by one-click versus confirm-page method and by the email they came from, keeping links that named no email in their own bucket", () => {
			const query = queueDigestQuery("Queue digest — unsubscribes by method × email kind");
			expect(query).toContain(`event = "${ANALYTICS_EVENTS.queueDigestUnsubscribed}"`);
			expect(query).toContain('coalesce(kind, "untagged") as email_kind');
			expect(query).toContain("| stats count(*) as unsubscribes, count_distinct(user_id) as users by method, email_kind");
		});
	});

	it("carries oauth_client_id on the recent-conversions table so a consent-screen signup names the client that sent it", () => {
		const recent = widgetQueries().find((q) => q.includes("landing_path, first_seen_at"));
		assert(recent, "the recent-conversions widget must exist");
		expect(recent).toContain("oauth_client_id");
	});

	it("buckets every signup by the OAuth client that drove it, keeping the consent-screen share readable against the organic \"none\" bucket", () => {
		const query = widgetQueries().find((q) => q.includes("as signups by client"));
		assert(query, "the dashboard must aggregate user_created by OAuth client");
		expect(query).toContain('coalesce(oauth_client_id, "none") as client');
		expect(query).toContain(`event = "${CONVERSION_EVENTS.userCreated}"`);
	});

	it("the homepage version widget compares versions by distinct visitor_id (the id the conversion also carries), with raw landings alongside", () => {
		const queries = widgetQueries();
		const byVersion = queries.find((q) =>
			q.includes("stats count_distinct(visitor_id) as visitors, count(*) as landings by version"),
		);
		expect(byVersion).toBeDefined();
		expect(byVersion).toContain("coalesce(experiment_variant, utm_content) as version");
		expect(byVersion).toContain(`event = "${ANALYTICS_EVENTS.pageview}"`);
		expect(byVersion).toContain("| sort visitors desc");
		expect(byVersion).not.toContain("count_distinct(visitor_hash)");
	});

	it("the homepage history widgets count exposures from the current split only", () => {
		const homepageQueries = buildBody()
			.widgets.filter(({ properties }) => [
				"Homepage — distinct visitors and landings by version",
				"Homepage — visitors, and signups whose first page was the homepage",
			].includes(String(properties.title)))
			.map((widget) => String(widget.properties.query));
		expect(homepageQueries.length).toBe(2);
		for (const query of homepageQueries) {
			expect(query).toContain(`experiment in ["${campaignTag(HOMEPAGE_SPLIT)}"]`);
			expect(query).not.toContain("homepage-split-e3");
		}
	});

	it("counts distinct assigned visitors and signups by arm using only exposures from the current test", () => {
		const widget = buildBody().widgets.find(({ properties }) =>
			properties.title === "Homepage — assigned visitors vs signups by arm",
		);
		assert(widget, "the homepage arm visitor and signup widget must exist");
		expect(widget).toMatchObject({
			type: "log", x: 0, y: 186, width: 12, height: 8,
			properties: { view: "bar" },
		});
		const query = String(widget.properties.query);
		expect(query).toContain("coalesce(experiment_variant, homepage_variant) as arm");
		expect(query).toContain(`| filter (stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}" and experiment = "${campaignTag(HOMEPAGE_SPLIT)}") or (stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}" and ispresent(homepage_variant))`);
		expect(query).toContain('| filter arm in ["variant-e", "variant-f"]');
		expect(query).toContain("| filter ispresent(visitor_id)");
		expect(query).toContain("| stats count_distinct(visitor_id) as visitors by arm, event");
		expect(query).toContain("| sort arm asc");
	});

	it("counts distinct signups by homepage arm and tier", () => {
		const widget = buildBody().widgets.find(({ properties }) =>
			properties.title === "Signups by homepage arm × tier",
		);
		assert(widget, "the homepage arm and tier signup widget must exist");
		expect(widget).toMatchObject({
			type: "log", x: 12, y: 186, width: 12, height: 8,
			properties: { view: "table" },
		});
		const query = String(widget.properties.query);
		expect(query).toContain("homepage_variant as arm");
		expect(query).toContain(`| filter stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}" and ispresent(homepage_variant)`);
		expect(query).toContain('| filter arm in ["variant-e", "variant-f"]');
		expect(query).toContain("| stats count_distinct(user_id) as signups by arm, tier");
		expect(query).toContain("| sort signups desc");
	});

	it("the homepage conversion widget counts only signups whose landing path was the homepage", () => {
		const queries = widgetQueries();
		const visitorsVsSignups = queries.find((q) => q.includes('landing_path = "/"'));
		expect(visitorsVsSignups).toBeDefined();
		expect(visitorsVsSignups).toContain(`event = "${ANALYTICS_EVENTS.pageview}"`);
		expect(visitorsVsSignups).toContain(`event = "${CONVERSION_EVENTS.userCreated}"`);
		expect(visitorsVsSignups).toContain("stats count_distinct(visitor_id) as visitors by event");
	});

	it("the landing-path tier widget counts distinct signups per landing path and tier", () => {
		const queries = widgetQueries();
		const byTier = queries.find((q) =>
			q.includes("stats count_distinct(user_id) as signups by landing, tier"),
		);
		expect(byTier).toBeDefined();
		expect(byTier).toContain(`event = "${CONVERSION_EVENTS.userCreated}"`);
		expect(byTier).toContain('coalesce(landing_path, "(none)") as landing');
	});

	// A section nobody clicks and a section nobody scrolls to are the same row in
	// the click stream; these widgets are the only thing that tells them apart.
	it("the page-depth widgets read only readers who left the site, so a click-through does not read as abandonment", () => {
		const depthQueries = widgetQueries().filter((q) => q.includes(`event = "${ANALYTICS_EVENTS.pageDepth}"`));
		expect(depthQueries.length).toBe(2);
		for (const query of depthQueries) {
			expect(query).toContain('exit_kind = "left_site"');
			expect(query).not.toContain("navigated_onward");
		}
		expect(depthQueries.some((q) => q.includes("median(unseen_px)"))).toBe(true);
		expect(depthQueries.some((q) => q.includes("by device_class"))).toBe(true);
	});

	it("audience pageview widgets read the single merged analytics group (both frontends already forwarded into it)", () => {
		const queries = widgetQueries();
		const distinctVisitors = queries.find((q) => q.includes("count_distinct(visitor_hash) as visitors by bin(1d)"));
		expect(distinctVisitors).toBeDefined();
		expect(distinctVisitors?.startsWith(`SOURCE '${ANALYTICS_LOG_GROUP}' | `)).toBe(true);
	});

	it("the blog-traffic widget reads the analytics group but re-scopes to blog origin via @logStream", () => {
		const queries = widgetQueries();
		const blog = queries.find((q) => q.includes("stats count(*) as pageviews by path"));
		expect(blog).toBeDefined();
		expect(blog?.startsWith(`SOURCE '${ANALYTICS_LOG_GROUP}' | `)).toBe(true);
		expect(blog).toContain(`| filter @logStream like "${BLOG_SITE_LOG_GROUP}/"`);
		expect(blog).toContain(`event = "${ANALYTICS_EVENTS.pageview}"`);
	});

	it("the readers widget counts distinct user_ids from article_read events (not pageviews) — distinguishes opening the reader from explicitly marking-as-read", () => {
		const queries = widgetQueries();
		const readers = queries.find((q) => q.includes("authenticated_unique_readers"));
		expect(readers).toBeDefined();
		expect(readers).toContain(`event = "${ANALYTICS_EVENTS.articleRead}"`);
		expect(readers).toContain("count_distinct(user_id)");
	});

	it("the readers widget sums opened_in_reader next to the articles marked read — the per-user viewedAt stamp says whether the reader was opened before the article was marked read", () => {
		const queries = widgetQueries();
		const readers = queries.find((q) => q.includes("authenticated_unique_readers"));
		expect(readers).toContain("count(*) as articles_marked_read");
		expect(readers).toContain("sum(opened_in_reader) as opened_in_reader_first");
	});

	it("the opens widget counts distinct authenticated visitors on the reader view path — funnel companion to the readers widget", () => {
		const queries = widgetQueries();
		const opens = queries.find((q) => q.includes("reader_opens"));
		expect(opens).toBeDefined();
		expect(opens).toContain(`event = "${ANALYTICS_EVENTS.pageview}"`);
		expect(opens).toContain("\\/view$");
	});

	it("the opens widget's path pattern actually matches a real authenticated reader permalink — asserting only that the query mentions \\/view$ let a pattern one path segment short ship and plot nothing for weeks", () => {
		const opens = widgetQueries().find((q) => q.includes("reader_opens"));
		assert(opens, "the reader_opens widget must exist");
		const source = opens.match(/\| filter path like \/(\S+)\/ \|/)?.[1];
		assert(source, "the opens widget must filter on a regex literal");
		const pattern = new RegExp(source);
		expect(pattern.test(`${READLIST_PATH}/58b83c9aad6a5c0a32f6d8caa3a69bbc/view`)).toBe(true);
		expect(pattern.test("/view/example.com/some-article")).toBe(false);
		expect(pattern.test(READLIST_PATH)).toBe(false);
	});

	it("the device-mix widget slices pageviews by the composite device_class / browser key so the audience's device+browser usage is visible at pageview scale (not just the authenticated-reader cohort), excluding pageviews logged before the field shipped and the no-signal \"other\" (no-User-Agent) bucket so the pie reads as real devices", () => {
		const queries = widgetQueries();
		const device = queries.find((q) => q.includes("stats count(*) as pageviews by device_browser"));
		expect(device).toBeDefined();
		expect(device).toContain(`event = "${ANALYTICS_EVENTS.pageview}"`);
		expect(device).toContain('concat(device_class, " / ", coalesce(browser, "-")) as device_browser');
		expect(device).toContain('| filter ispresent(device_class) and device_class != "other"');
		expect(device).toContain("| limit 10");
	});

	it("the device-trend widget counts distinct visitors per device_class per day (excluding the no-signal \"other\" bucket) so the device mix is trackable over time", () => {
		const queries = widgetQueries();
		const trend = queries.find((q) => q.includes("count_distinct(visitor_hash) as visitors by device_class, bin(1d)"));
		expect(trend).toBeDefined();
		expect(trend).toContain(`event = "${ANALYTICS_EVENTS.pageview}"`);
		expect(trend).toContain('ispresent(visitor_hash) and ispresent(device_class) and device_class != "other"');
	});

	it("the internal-clicks widget surfaces utm_content as the element so the dashboard shows which tab/button was clicked (e.g. install-tabs → firefox), not just the section", () => {
		const queries = widgetQueries();
		const clicks = queries.find((q) => q.includes(`event = "${ANALYTICS_EVENTS.click}"`));
		expect(clicks).toBeDefined();
		expect(clicks).toContain('coalesce(utm_source, "-") as section');
		expect(clicks).toContain('coalesce(utm_content, "-") as element');
		expect(clicks).toContain("stats count(*) as clicks by section, element");
	});

	describe("public reader control widgets", () => {
		function perControlQuery(): string {
			const query = widgetQueries().find((q) => q.includes("sum(visitor_clicks) as clicks"));
			assert(query, "the per-control clicks/visitors widget must exist");
			return query;
		}

		function firstControlSignupQuery(): string {
			const query = widgetQueries().find((q) => q.includes("earliest(control) as first_control"));
			assert(query, "the first-control signup widget must exist");
			return query;
		}

		it("counts reader-view clicks per control off utm_term=reader-public, not the interim view-article proxy", () => {
			const query = perControlQuery();
			expect(query).toContain('coalesce(utm_term, "") = "reader-public"');
			expect(query).not.toContain('utm_source = "view-article"');
		});

		it("folds the Save button into the per-control table as a save-intent row on the reader_view surface", () => {
			const query = perControlQuery();
			expect(query).toContain(`coalesce(surface, "") = "${SAVE_SURFACES.readerView}"`);
			expect(query).toContain(`if(event = "${ANALYTICS_EVENTS.viewSaveIntent}", "save", coalesce(utm_content, "-"))`);
		});

		it("matches only reader_view save intents, so the Keep this one block's Save is counted once, by its click", () => {
			const query = perControlQuery();
			const saveIntentClause = query.match(/event = "view_save_intent" and coalesce\(surface, ""\) = "[^"]*"/g);
			expect(saveIntentClause).toEqual([
				`event = "${ANALYTICS_EVENTS.viewSaveIntent}" and coalesce(surface, "") = "${SAVE_SURFACES.readerView}"`,
			]);
		});

		it("counts distinct visitors exactly via a per-visitor stage rather than the approximate count_distinct", () => {
			const query = perControlQuery();
			expect(query).toContain("by control, visitor_id");
			expect(query).toContain("count(*) as visitors by control");
			expect(query).not.toContain("count_distinct");
		});

		it("credits each anonymous visitor's signup to the first reader-view control they touched, only when the signup follows the touch", () => {
			const query = firstControlSignupQuery();
			expect(query).toContain(`stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}"`);
			expect(query).toContain("earliest(control) as first_control");
			expect(query).toContain("sum(last_signup_ms > first_touch_ms) as signed_up_after");
			expect(query).not.toContain("count_distinct");
		});

		it("guards is_authenticated so an absent field cannot silently drop signups, and surfaces crawler-only visitors", () => {
			const query = firstControlSignupQuery();
			expect(query).toContain("coalesce(is_authenticated, 0) = 0");
			expect(query).toContain("sum(visitor_events = touches) as touch_only_visitors");
		});

		it("uses one identical reader-view click condition across both widgets so the two never drift apart", () => {
			const clickCondition = 'event = "click" and coalesce(utm_term, "") = "reader-public"';
			expect(perControlQuery()).toContain(clickCondition);
			expect(firstControlSignupQuery()).toContain(clickCondition);
		});
	});

	it("scopes the reader funnel to the reader_view and reader_view_end surfaces plus the saves recorded before the surface dimension existed", () => {
		const queries = widgetQueries();
		const funnel = queries.find((q) => q.includes(`event = "${ANALYTICS_EVENTS.viewOpened}"`) && q.includes(`event = "${ANALYTICS_EVENTS.viewSaveIntent}"`));
		expect(funnel).toBeDefined();
		expect(funnel).toContain(`surface in ["${SAVE_SURFACES.readerView}", "${SAVE_SURFACES.readerViewEnd}"]`);
		expect(funnel).toContain("not ispresent(surface)");
	});

	it("scopes the anonymous reader outcome widget to the same reader surface the funnel uses", () => {
		const queries = widgetQueries();
		const outcomes = queries.find((q) => q.includes("stats count(*) as attempts by outcome") && q.includes("is_authenticated = 0"));
		expect(outcomes).toBeDefined();
		expect(outcomes).toContain(`surface in ["${SAVE_SURFACES.readerView}", "${SAVE_SURFACES.readerViewEnd}"]`);
		expect(outcomes).toContain("is_authenticated = 0");
	});

	it("breaks anonymous save-intent down by the device_class / browser the event now carries, so the client behind an anonymous save prompt is readable off the dashboard instead of a fuzzy timestamp join against an access log that expires", () => {
		const deviceBreakdown = widgetQueries().find((q) => q.includes("stats count(*) as save_intents by device_browser"));
		assert(deviceBreakdown, "the anonymous save-intent device breakdown widget must exist");
		expect(deviceBreakdown).toContain(`event = "${ANALYTICS_EVENTS.viewSaveIntent}"`);
		expect(deviceBreakdown).toContain("is_authenticated = 0");
		expect(deviceBreakdown).toContain('concat(coalesce(device_class, "unclassified"), " / ", coalesce(browser, "-")) as device_browser');
	});

	it("leaves the by-surface breakdown unscoped, so every new save surface shows up as its own row without a dashboard change", () => {
		const queries = widgetQueries();
		const breakdown = queries.find((q) => q.includes("stats count(*) as saves by surface, save_client, content_class"));
		expect(breakdown).toBeDefined();
		expect(breakdown).not.toContain("surface in [");
	});

	it("the errors widget is a latest-first table over the errors funnel", () => {
		const errorWidget = buildBody().widgets.find(
			(w) => typeof w.properties.query === "string" && w.properties.query.includes("coalesce(message, reason) as detail"),
		);
		expect(errorWidget).toBeDefined();
		expect(errorWidget?.properties.view).toBe("table");
		const query = errorWidget?.properties.query;
		expect(query).toContain("| sort @timestamp desc");
		expect(query).toContain("| limit 100");
		expect(query).toContain(`SOURCE '${ERRORS_LOG_GROUP}' | fields @timestamp, level`);
	});

	// Regression guard for a bug that reached production: the widget re-tested
	// `level = "ERROR"` on lines whose level lived in the Lambda-Text preamble that
	// extractJsonPayload strips before forwarding. The funnel filled correctly and
	// the table stayed empty. Membership of the group is the classification, so any
	// filter here can only subtract from what the forwarder already decided.
	it("applies no filter — the forwarder already classified every line it wrote", () => {
		const errorWidget = buildBody().widgets.find(
			(w) => typeof w.properties.query === "string" && w.properties.query.includes("coalesce(message, reason) as detail"),
		);
		expect(errorWidget?.properties.query).not.toContain("| filter");
	});

	it("names no per-project log group at all — naming one would reintroduce the 50-group cap the funnel exists to escape", () => {
		const errorQuery = widgetQueries().find((q) => q.includes("coalesce(message, reason) as detail"));
		expect(errorQuery).toBeDefined();
		expect(errorQuery).toContain(`SOURCE '${ERRORS_LOG_GROUP}'`);
		for (const logGroup of [...Object.values(SAVE_LINK_LAMBDA_NAMES).map((n) => `/aws/lambda/${n}-handler`), ...Object.values(LOG_GROUPS), BLOG_SITE_LOG_GROUP]) {
			expect(errorQuery).not.toContain(`SOURCE '${logGroup}'`);
		}
	});

	it("attributes an error to its origin via @logStream, which the funnel stamps as <sourceGroup>/<sourceStream>", () => {
		const errorQuery = widgetQueries().find((q) => q.includes("coalesce(message, reason) as detail"));
		expect(errorQuery).toContain("@logStream as origin");
	});

	it("every stream used by an emitter (STREAMS) is referenced by at least one widget query — adding a new stream without a widget fails CI", () => {
		const referenced = collectReferencedStreams();
		const declared = new Set(Object.values(STREAMS));
		// Streams no widget QUERY names.
		//
		// parse-errors IS surfaced, by routing rather than by a query term: the
		// forwarder writes it into the errors funnel and the errors widget shows
		// everything in that group unfiltered. ERROR_STREAMS is what guarantees it
		// arrives, and observability-filter.test.ts is what guards that.
		const ignored = new Set<string>([
			STREAMS.parseErrors,
		]);
		expect(ignored.size).toBe(1);
		const missing = [...declared].filter((s) => !referenced.has(s) && !ignored.has(s));
		expect(missing).toEqual([]);
	});

	it("every event in ANALYTICS_EVENTS / CONVERSION_EVENTS / SUBSCRIPTION_EVENTS / QUEUE_DIGEST_EVENTS is referenced by at least one widget query on the analytics dashboard or an /admin/dashboards page, except the events kept query-only on purpose", () => {
		const referenced = collectReferencedEvents([...widgetQueries(), ...adminDashboardQueries()]);
		const queryOnlyEvents: readonly { event: string; reason: string }[] = [
			{
				event: ANALYTICS_EVENTS.epubImagesOverBudget,
				reason:
					"Counts EPUB downloads whose images the embed budget dropped, read with an ad-hoc Logs Insights query. The reader still gets a complete 200 download, so no widget watches it; these used to be logError rows in /readplace/errors.",
			},
			{
				event: ANALYTICS_EVENTS.epubSent,
				reason:
					"Counts Send to Kindle and Email me the EPUB presses by destination and outcome, read with an ad-hoc Logs Insights query for the launch measurement 28 days after release.",
			},
			{
				event: ANALYTICS_EVENTS.viewEndCtaShown,
				reason: "Counts renders of the public reader's Keep this one block, read with the Logs Insights query in plan 02 Verification 5.",
			},
			{
				event: ANALYTICS_EVENTS.epubFormStep,
				reason:
					"Counts the converter form's focus, paste, invalid and submit steps, read with a Logs Insights query after the next converter ad pilot.",
			},
			{
				event: ANALYTICS_EVENTS.epubRefused,
				reason:
					"Counts converter submissions the server did not take, read with a Logs Insights query after the next converter ad pilot.",
			},
			{
				event: ANALYTICS_EVENTS.epubFailed,
				reason:
					"Counts converter submissions the server took or looked up without making a file, read with a Logs Insights query after the next converter ad pilot.",
			},
		];
		const queryOnly = new Set(queryOnlyEvents.map((e) => e.event));
		expect(queryOnly.size).toBe(6);
		const declared = [
			...Object.values(ANALYTICS_EVENTS),
			...Object.values(CONVERSION_EVENTS),
			...Object.values(SUBSCRIPTION_EVENTS),
			...Object.values(QUEUE_DIGEST_EVENTS),
			...Object.values(ENGAGEMENT_EVENTS),
			...Object.values(LIFECYCLE_EMAIL_EVENTS),
		];
		const missing = declared.filter((e) => !referenced.has(e) && !queryOnly.has(e));
		expect(missing).toEqual([]);
	});

	it("every stream literal in a widget query is a declared STREAMS value (no manual-edit drift back to raw strings)", () => {
		const referenced = collectReferencedStreams();
		const declared = new Set<string>(Object.values(STREAMS));
		const unknown = [...referenced].filter((s) => !declared.has(s));
		expect(unknown).toEqual([]);
	});

	it("every event literal in a widget query is a declared *_EVENTS value (no manual-edit drift back to raw strings)", () => {
		const referenced = collectReferencedEvents(widgetQueries());
		const declared = new Set<string>([
			...Object.values(ANALYTICS_EVENTS),
			...Object.values(CONVERSION_EVENTS),
			...Object.values(SUBSCRIPTION_EVENTS),
			...Object.values(QUEUE_DIGEST_EVENTS),
			...Object.values(ENGAGEMENT_EVENTS),
			...Object.values(LIFECYCLE_EMAIL_EVENTS),
			GMAIL_FILTER_REWRITE_FAILED_EVENT,
			GMAIL_FORWARDING_CONFIRM_FAILED_EVENT,
		]);
		const unknown = [...referenced].filter((e) => !declared.has(e));
		expect(unknown).toEqual([]);
	});

	function metricWidgetsIn(widgets: readonly DashboardWidget[], namespace: string) {
		return widgets.filter(
			(w) =>
				w.type === "metric" &&
				Array.isArray(w.properties.metrics) &&
				w.properties.metrics.some((m) => Array.isArray(m) && m[0] === namespace),
		);
	}

	it("references the Readplace/Imports metric so the singleValue widget is wired to the LogMetricFilter", () => {
		const metricWidgets = metricWidgetsIn(buildBody().widgets, METRICS.importsCompleted.namespace);
		expect(metricWidgets).toHaveLength(1);
		expect(metricWidgets[0]?.properties.metrics).toEqual([
			[METRICS.importsCompleted.namespace, METRICS.importsCompleted.name, { stat: "Sum" }],
		]);
	});

	it("charts highlight creates, deletes and note saves per day, by event and note action", () => {
		const widget = buildBody().widgets.find(({ properties }) => properties.title === "Highlights created / deleted");
		assert(widget, "the highlights created / deleted widget must exist");
		expect(widget).toMatchObject({
			type: "log",
			x: 0,
			y: 106,
			width: 12,
			height: 8,
			properties: { view: "timeSeries" },
		});
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(
			`| filter stream = "${STREAMS.analytics}" and (event = "${ANALYTICS_EVENTS.highlightCreated}" or event = "${ANALYTICS_EVENTS.highlightDeleted}" or event = "${ANALYTICS_EVENTS.highlightNoteSaved}")`,
		);
		expect(query).toContain("| stats count(*) as highlights by event, action, bin(1d)");
	});

	it("follows logged-out highlights from kept in the browser to claimed into an account", () => {
		const widget = buildBody().widgets.find(
			({ properties }) => properties.title === "Logged-out highlights: kept, limit reached, handed over, claimed",
		);
		assert(widget, "the logged-out highlights widget must exist");
		expect(widget).toMatchObject({ type: "log", x: 0, y: 350, width: 24, height: 8, properties: { view: "table" } });
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(
			`event in ["${ANALYTICS_EVENTS.viewHighlight}","${ANALYTICS_EVENTS.viewHighlightsHandedOver}","${ANALYTICS_EVENTS.viewHighlightsClaimed}"]`,
		);
		expect(query).toContain("by event, action, bin(1d)");
	});

	it("counts highlight creates and creates deleted within 30 s, by origin, beside the created / deleted chart", () => {
		const widget = buildBody().widgets.find(
			({ properties }) => properties.title === "Highlights by origin: creates and quick deletes",
		);
		assert(widget, "the highlights-by-origin widget must exist");
		expect(widget).toMatchObject({
			type: "log",
			x: 12,
			y: 106,
			width: 12,
			height: 8,
			properties: { view: "table" },
		});
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(`| filter stream = "${STREAMS.analytics}"`);
		expect(query).toContain(`| filter event in ["${ANALYTICS_EVENTS.highlightCreated}", "${ANALYTICS_EVENTS.highlightDeleted}"]`);
		expect(query).toContain(
			"| fields toMillis(@timestamp) as ms | stats earliest(origin) as first_origin, count(*) as events, max(ms) - min(ms) as lifeMs by highlight_id | filter ispresent(first_origin) | stats count(*) as creates, sum(events = 2 and lifeMs < 30000) as quickDeletes by first_origin",
		);
	});

	it("charts highlight opens per day by where the reader clicked them, beside the re-anchored metrics", () => {
		const widget = buildBody().widgets.find(
			({ properties }) => properties.title === "Highlights opened per day, by where they were clicked",
		);
		assert(widget, "the highlights opened widget must exist");
		expect(widget).toMatchObject({
			type: "log",
			x: 12,
			y: 114,
			width: 12,
			height: 8,
			properties: { view: "timeSeries" },
		});
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(
			`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.highlightOpened}"`,
		);
		expect(query).toContain("| stats count(*) as opened by origin, bin(1d)");
	});

	it("charts highlights copied per day by surface, panel and rail alike, with logged-out /view copies as their own series, on a row of its own below the logged-out highlights, above the counter row", () => {
		const widget = buildBody().widgets.find(
			({ properties }) => properties.title === "Highlights copied per day, by surface",
		);
		assert(widget, "the highlights copied widget must exist");
		expect(widget).toMatchObject({
			type: "log",
			x: 0,
			y: 358,
			width: 12,
			height: 8,
			properties: { view: "timeSeries" },
		});
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(
			`| filter stream = "${STREAMS.analytics}" and (event = "${ANALYTICS_EVENTS.highlightCopied}" or (event = "${ANALYTICS_EVENTS.viewHighlight}" and action = "copied"))`,
		);
		expect(query).toContain('| fields coalesce(surface, "view") as copiedOn | stats count(*) as copied by copiedOn, bin(1d)');
	});

	it("charts highlights shared per day by method beside the highlights copied, with no highlight text in the query", () => {
		const widget = buildBody().widgets.find(
			({ properties }) => properties.title === "Highlights shared per day, by method",
		);
		assert(widget, "the highlights shared widget must exist");
		expect(widget).toMatchObject({
			type: "log",
			x: 12,
			y: 358,
			width: 12,
			height: 8,
			properties: { view: "timeSeries" },
		});
		const query = widget.properties.query;
		assert(typeof query === "string");
		expect(query).toContain(
			`fields @timestamp, method | filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.highlightShared}"`,
		);
		expect(query).toContain("| stats count(*) as shared by method, bin(1d)");
	});

	it("charts the anchored, moved and orphaned Readplace/Highlights metrics in one row of their own below the highlights row", () => {
		const metricWidgets = metricWidgetsIn(buildBody().widgets, METRICS.highlightsAnchored.namespace);
		expect(metricWidgets).toHaveLength(1);
		expect(metricWidgets[0]).toMatchObject({
			x: 0, y: 114, width: 12, height: 8,
			properties: {
				title: "Highlights re-anchored after a recrawl — anchored, moved, orphaned per day",
				view: "timeSeries",
				metrics: [
					[METRICS.highlightsAnchored.namespace, METRICS.highlightsAnchored.name, { stat: "Sum" }],
					[METRICS.highlightsMoved.namespace, METRICS.highlightsMoved.name, { stat: "Sum" }],
					[METRICS.highlightsOrphaned.namespace, METRICS.highlightsOrphaned.name, { stat: "Sum" }],
				],
			},
		});
	});

	it("wires a singleValue counter to each Readplace/Gmail terminal-failure metric (one produced by hutch, one by inbox), so a filter that stops matching reads as a flat zero rather than vanishing", () => {
		const metricWidgets = metricWidgetsIn(buildBody().widgets, GMAIL_METRIC_NAMESPACE);
		expect(metricWidgets.map((w) => w.properties.metrics)).toEqual([
			[[GMAIL_METRIC_NAMESPACE, GMAIL_FILTER_REWRITE_FAILED_METRIC, { stat: "Sum" }]],
			[[GMAIL_METRIC_NAMESPACE, GMAIL_FORWARDING_CONFIRM_FAILED_METRIC, { stat: "Sum" }]],
		]);
	});

	it("breaks Gmail terminal failures down by event and reason off the errors funnel, so the reason behind an alarm is readable the moment it pages", () => {
		const breakdown = widgetQueries().find((q) => q.includes("as failures by event, reason"));
		assert(breakdown, "the Gmail terminal-failure breakdown widget must exist");
		expect(breakdown.startsWith(`SOURCE '${ERRORS_LOG_GROUP}' | `)).toBe(true);
		expect(breakdown).toContain(`event = "${GMAIL_FILTER_REWRITE_FAILED_EVENT}"`);
		expect(breakdown).toContain(`event = "${GMAIL_FORWARDING_CONFIRM_FAILED_EVENT}"`);
		expect(breakdown).toContain("stats count(*) as failures by event, reason");
	});

	it("gives every analytics metric filter its own counter widget, so a filter whose pattern stops matching reads as a visible flat zero instead of silently going missing from the dashboard", () => {
		const metricWidgets = metricWidgetsIn(buildBody().widgets, ANALYTICS_METRIC_NAMESPACE);
		expect(
			metricWidgets.map((w) => [w.properties.title, w.properties.metrics]),
		).toEqual(
			Object.values(ANALYTICS_METRIC_FILTERS).map((filter) => [
				filter.widgetTitle,
				[[ANALYTICS_METRIC_NAMESPACE, filter.metricName, { stat: "Sum" }]],
			]),
		);
	});

	it("lays the counter row out below every other widget and across the full 24-column grid, so moving the row cannot park it on top of the row above", () => {
		const widgets = buildBody().widgets;
		const counters = metricWidgetsIn(widgets, ANALYTICS_METRIC_NAMESPACE);
		const rowTop = Math.min(...counters.map((w) => w.y));
		const bottomOfTheRest = Math.max(
			...widgets.filter((w) => !counters.includes(w)).map((w) => w.y + w.height),
		);

		expect(new Set(counters.map((w) => w.y)).size).toBe(1);
		expect(rowTop).toBeGreaterThanOrEqual(bottomOfTheRest);
		expect(counters.map((w) => [w.x, w.x + w.width])).toEqual([
			[0, 8],
			[8, 16],
			[16, 24],
		]);
	});

	it("every log widget except the cross-group errors widgets reads only the never-expire analytics group — the scan-only-analytics-bytes invariant", () => {
		const analyticsPrefix = `SOURCE '${ANALYTICS_LOG_GROUP}' | `;
		const errorsPrefix = `SOURCE '${ERRORS_LOG_GROUP}' | `;
		const nonErrorQueries = buildBody()
			.widgets.filter((w) => w.type === "log")
			.map((w) => w.properties.query)
			.filter((q): q is string => typeof q === "string")
			.filter((q) => !q.startsWith(errorsPrefix));
		expect(nonErrorQueries.length).toBeGreaterThan(0);
		for (const q of nonErrorQueries) {
			expect(q.startsWith(analyticsPrefix)).toBe(true);
		}
	});

	// The dashboard must reference ONLY groups its owning stack creates. That is
	// what lets it move to the platform stack, which deploys before every project
	// and so can never depend on a project-owned group existing.
	it("reads exactly two log groups, both funnel destinations", () => {
		const sources = new Set(
			widgetQueries().flatMap((q) => [...q.matchAll(/SOURCE '([^']+)'/g)].map((m) => m[1])),
		);
		expect([...sources].sort()).toEqual([ANALYTICS_LOG_GROUP, ERRORS_LOG_GROUP].sort());
	});

	it("the errors widget reads the errors funnel, not the analytics group", () => {
		const errorQuery = widgetQueries().find((q) => q.includes("coalesce(message, reason) as detail"));
		expect(errorQuery).toBeDefined();
		expect(errorQuery?.startsWith(`SOURCE '${ERRORS_LOG_GROUP}' | `)).toBe(true);
	});

	// Replaces a test that asserted the widget EXCLUDED hutch's origin. That shape
	// was correct only while hutch and the subscription Lambdas were the sole
	// occupants of the analytics group: an excluding filter admits every origin
	// nobody thought about, so each new project would have joined this widget
	// silently. It now names the origins it accepts.
	it("the subscription state-changes widget names its origins rather than excluding one", () => {
		const q = widgetQueries().find(
			(x) => x.includes("subscription_id, reason") && x.includes(`stream = "${STREAMS.subscriptions}"`),
		);
		expect(q).toBeDefined();
		expect(q?.startsWith(`SOURCE '${ANALYTICS_LOG_GROUP}' | `)).toBe(true);
		expect(q).not.toContain("not like");
		expect(q).toContain(`@logStream like "${LOG_GROUPS.subscriptionEvents}/"`);
		expect(q).toContain(`@logStream like "${LOG_GROUPS.sendTrialFeedbackEmail}/"`);
	});

	it("keeps hutch's checkout events out of the state-changes widget, which is about the Lambda-driven state machine", () => {
		const q = widgetQueries().find(
			(x) => x.includes("subscription_id, reason") && x.includes(`stream = "${STREAMS.subscriptions}"`),
		);
		expect(q).not.toContain(`@logStream like "${LOG_GROUPS.hutchHandler}/"`);
	});

	// The guard that makes the record load-bearing: a Lambda added to LAMBDA_NAMES
	// without an entry fails to compile, and one added with an entry but no log
	// group must not silently leak into a widget about subscription state.
	it("decides every LAMBDA_NAMES entry — an unlisted Lambda cannot reach this widget by default", () => {
		const q = widgetQueries().find(
			(x) => x.includes("subscription_id, reason") && x.includes(`stream = "${STREAMS.subscriptions}"`),
		);
		const named = Object.values(LOG_GROUPS).filter((g) => q?.includes(`@logStream like "${g}/"`));
		expect(named).toHaveLength(Object.keys(LAMBDA_NAMES).length - 1);
	});

	it("both checkout-funnel widgets read the analytics group — checkout events are web-app-emitted subscriptions-stream data now forwarded there", () => {
		const checkoutQueries = widgetQueries().filter((x) =>
			x.includes(SUBSCRIPTION_EVENTS.checkoutReturnFailed),
		);
		expect(checkoutQueries).toHaveLength(2);
		for (const q of checkoutQueries) {
			expect(q.startsWith(`SOURCE '${ANALYTICS_LOG_GROUP}' | `)).toBe(true);
			expect(q).toContain(SUBSCRIPTION_EVENTS.checkoutCompleted);
			expect(q).toContain(SUBSCRIPTION_EVENTS.checkoutReturnFailed);
		}
		const perDay = checkoutQueries.find((q) => q.includes("bin(1d)"));
		expect(perDay).toContain(
			"stats count_distinct(user_id) as users, count(*) as events by bin(1d), event",
		);
		const detail = checkoutQueries.find((q) => q.includes("as detail"));
		expect(detail).toContain(`stats count(*) as n by event, coalesce(variant, reason, "-") as detail`);
	});

	it("the conversions widget splits completed checkouts by paid_now (a $0 trial capture is not revenue) and counts saved-card resubscribes, which never pass through Checkout", () => {
		const q = widgetQueries().find((x) => x.includes(SUBSCRIPTION_EVENTS.resubscribeCompleted));
		expect(q).toBeDefined();
		expect(q?.startsWith(`SOURCE '${ANALYTICS_LOG_GROUP}' | `)).toBe(true);
		expect(q).toContain(SUBSCRIPTION_EVENTS.checkoutCompleted);
		expect(q).toContain("stats count_distinct(user_id) as users by bin(1d), event, paid_now");
		expect(q).not.toContain(SUBSCRIPTION_EVENTS.checkoutStarted);
	});

	it("counts each first-visit Meta EPUB browser once per milestone, even with repeated polls and downloads", () => {
		const visits = widgetQueries().find((q) => q.includes("as books_downloaded"));
		expect(visits).toContain('event = "pageview" and meta_epub_candidate = 1');
		expect(visits).toContain("and ispresent(referrer_host)");
		expect(visits).toContain('path = "/article-to-epub"');
		expect(visits).toContain('utm_source = "meta" and utm_medium = "paid_social" and utm_campaign = "epub_01"');
		expect(visits).toContain('utm_content in ["try-epub","try-epub-book"]');
		expect(visits).toContain('event = "epub_ready"');
		expect(visits).toContain('event = "epub_book_started"');
		expect(visits).toContain('event = "epub_downloaded"');
		expect(visits).toContain('event = "epub_book_downloaded"');
		expect(visits).toContain("by visitor_id | filter ispresent(creative)");
		expect(visits).toContain("by creative");
		expect(visits).not.toContain("fbclid");
	});

	it("joins the Meta EPUB signup to activation and real charges by user, then to its first landing by browser", () => {
		const accounts = widgetQueries().find((q) => q.includes("as paying_visitors"));
		expect(accounts).toContain('event = "pageview" and meta_epub_candidate = 1');
		expect(accounts).toContain("and ispresent(referrer_host)");
		expect(accounts).toContain('event = "user_created" and landing_path = "/article-to-epub"');
		expect(accounts).toContain('utm_source = "meta" and utm_medium = "paid_social" and utm_campaign = "epub_01"');
		expect(accounts).toContain('event = "activation_threshold_reached"');
		expect(accounts).toContain('event = "charge_succeeded"');
		expect(accounts).toContain('event in ["checkout_completed","resubscribe_completed"] and paid_now = true');
		expect(accounts).toContain("by coalesce(user_id, visitor_id) as identity_key");
		expect(accounts).toContain("by browser_id | filter ispresent(creative)");
		expect(accounts).toContain("by creative");
	});

	it("widget positions do not overlap so every chart is visible side-by-side, not stacked", () => {
		const body = buildBody();
		for (let i = 0; i < body.widgets.length; i++) {
			for (let j = i + 1; j < body.widgets.length; j++) {
				const a = body.widgets[i];
				const b = body.widgets[j];
				const overlapX = a.x < b.x + b.width && b.x < a.x + a.width;
				const overlapY = a.y < b.y + b.height && b.y < a.y + a.height;
				expect({ overlap: overlapX && overlapY, widgets: [a.properties.title, b.properties.title] })
					.toEqual(expect.objectContaining({ overlap: false }));
			}
		}
	});

	it("puts the OAuth-client signups table and the save-refusals table side by side on one row", () => {
		const body = buildBody();
		const placeOf = (title: string) => {
			const widget = body.widgets.find(({ properties }) => properties.title === title);
			assert(widget, `${title} must exist`);
			return { x: widget.x, y: widget.y, width: widget.width, height: widget.height };
		};

		expect(placeOf("Signups by OAuth client (consent-screen acquisition)")).toEqual({ x: 0, y: 202, width: 12, height: 8 });
		expect(placeOf("Save refusals by code × client")).toEqual({ x: 12, y: 202, width: 12, height: 8 });
	});

	it("respects the CloudWatch 24-column grid (no widget exceeds the right edge)", () => {
		const body = buildBody();
		for (const w of body.widgets) {
			expect(w.x + w.width).toBeLessThanOrEqual(24);
		}
	});

	it("LOG_GROUPS is mechanically derived from LAMBDA_NAMES — hand-editing a LOG_GROUPS value out of sync with its LAMBDA_NAMES entry fails CI", () => {
		for (const key of Object.keys(LAMBDA_NAMES) as Array<keyof typeof LAMBDA_NAMES>) {
			expect(LOG_GROUPS[key]).toBe(`/aws/lambda/${LAMBDA_NAMES[key]}-handler`);
		}
		expect(Object.keys(LOG_GROUPS).sort()).toEqual(Object.keys(LAMBDA_NAMES).sort());
	});

	const VISITOR_ID_CLAUSE = `| filter (not ispresent(visitor_id)) or (visitor_id not in ["${EXCLUDED_VISITOR_ID}"]) `;
	const USER_ID_CLAUSE = `| filter (not ispresent(user_id)) or (user_id not in ["${EXCLUDED_USER_ID}"]) `;

	function queriesOf(body: ReturnType<typeof buildBody>): string[] {
		return body.widgets
			.map((w) => w.properties.query)
			.filter((q): q is string => typeof q === "string");
	}

	const CLAUSE_CASES: {
		name: string;
		overrides: Parameters<typeof buildBody>[0];
		stripped: readonly string[];
	}[] = [
		{ name: "both lists configured", overrides: {}, stripped: [] },
		{
			name: "visitor ids only",
			overrides: { excludedUserIds: [] },
			stripped: [USER_ID_CLAUSE],
		},
		{
			name: "user ids only",
			overrides: { excludedVisitorIds: [] },
			stripped: [VISITOR_ID_CLAUSE],
		},
		{
			name: "no list configured",
			overrides: { excludedVisitorIds: [], excludedUserIds: [] },
			stripped: [VISITOR_ID_CLAUSE, USER_ID_CLAUSE],
		},
	];

	it.each(CLAUSE_CASES)(
		"emits each exclusion clause only when its own list is configured, and is otherwise byte-identical ($name)",
		({ overrides, stripped }) => {
			const configured = queriesOf(buildBody());
			const actual = queriesOf(buildBody(overrides));
			expect(actual).toHaveLength(configured.length);
			for (let i = 0; i < actual.length; i++) {
				let expected = configured[i];
				for (const clause of stripped) expected = expected.split(clause).join("");
				expect(actual[i]).toBe(expected);
			}
			for (const clause of stripped) {
				for (const query of actual) expect(query).not.toContain(clause.trim());
			}
		},
	);

	it("prunes the owner by every configured key on exactly the same widgets, so no key can reach a widget the other misses", () => {
		const queries = queriesOf(buildBody());
		const byVisitorId = queries.filter((q) => q.includes("visitor_id not in"));

		expect(byVisitorId.length).toBeGreaterThan(0);
		expect(queries.filter((q) => q.includes("user_id not in"))).toEqual(byVisitorId);
	});

	it("reaches article_read and summary_toggled through the user_id key — both carry a user_id on every row and no visitor_id at all, so the visitor keys cannot prune an internal account from them", () => {
		for (const event of [ANALYTICS_EVENTS.articleRead, ANALYTICS_EVENTS.summaryToggled]) {
			const queries = queriesOf(buildBody()).filter((q) => q.includes(`event = "${event}"`));

			expect(queries.length).toBeGreaterThan(0);
			for (const q of queries) expect(q).toContain(USER_ID_CLAUSE.trim());
		}
	});

	it("guards every exclusion clause with its own not-ispresent half — Logs Insights reads a null field as absent, so a bare not-in or a bare != would drop the whole population that carries no such field instead of the owner or the crawler", () => {
		const emitted = queriesOf(buildBody()).flatMap((q) =>
			[
				...q.matchAll(
					/\| filter [^|]*?(?:visitor_id|user_id) not in \[[^\]]*\]\)|\| filter [^|]*?device_class != "bot"\)/g,
				),
			].map((m) => m[0].trim()),
		);

		expect(emitted.length).toBeGreaterThan(0);
		for (const clause of emitted) {
			const field = /\((\w+) (?:not in \[|!= ")/.exec(clause)?.[1];
			expect(field).toBeDefined();
			expect(clause).toContain(`(not ispresent(${field})) or`);
		}
	});
});

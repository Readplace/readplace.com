import assert from "node:assert";
import {
	BLOG_SITE_LOG_GROUP,
	GMAIL_FILTER_REWRITE_FAILED_EVENT,
	GMAIL_FILTER_REWRITE_FAILED_METRIC,
	GMAIL_FORWARDING_CONFIRM_FAILED_EVENT,
	GMAIL_FORWARDING_CONFIRM_FAILED_METRIC,
	GMAIL_METRIC_NAMESPACE,
} from "@packages/infra-components";
import { CLICK_SURFACES } from "@packages/web-shell";
import { campaignTag, HOMEPAGE_SPLIT } from "../web/experiments/homepage-split";
import { READLIST_PATH } from "../web/pages/readlist/readlist.url";
import { EPUB_DOWNLOAD_CONTENT } from "../web/shared/epub/epub-link";
import { VIEW_CRAWL_LIMIT_SOURCE } from "../web/pages/view/view-crawl-limit.component";
import {
	CONVERSION_EVENTS,
	type DashboardWidget,
	type ExcludedIdentities,
	excludeNonAudienceClauses,
	LIFECYCLE_EMAIL_EVENTS,
	logWidget,
	SUBSCRIPTION_EVENTS,
} from "@packages/dashboard-widgets";
import { LOG_GROUPS, METRICS, QUEUE_DIGEST_EVENTS } from "./events";
import { ANALYTICS_EVENTS, PAGE_EXIT_KINDS, SAVE_OUTCOMES, SAVE_SURFACES, STREAMS } from "@packages/web-analytics";
import { ANALYTICS_METRIC_FILTERS, ANALYTICS_METRIC_NAMESPACE } from "./metric-filters";
import { deepseekCostWidget } from "./deepseek-cost-widget";

export interface DashboardBody {
	widgets: DashboardWidget[];
}

export interface BuildAnalyticsDashboardDeps extends ExcludedIdentities {
	region: string;
	hutchLogGroupName: string;
	/** The never-expire destination group every analytics widget reads from. The
	 * forwarder copies the analytics streams out of every source group into here,
	 * so a widget scans only analytics bytes (roughly half the source volume) and
	 * queries reach the full retained history rather than the source's 30 days. */
	analyticsLogGroupName: string;
	/** The single group every source funnels its error output into. The error
	 * widget reads only this, which is what makes fleet coverage independent of
	 * anyone remembering to register a project — and what keeps the widget under
	 * the 50-log-group Logs Insights cap the account has already outgrown. */
	errorsLogGroupName: string;
}

/**
 * Now that every source group's analytics lines land in the one destination
 * group, a widget that used to be scoped by *which* group it read must re-scope
 * by origin. The forwarder names each destination stream `<sourceGroup>/<stream>`,
 * so `@logStream like "<sourceGroup>/"` keeps only lines that came from that
 * source (and `not like` drops them). The double-quoted form is a substring match,
 * not a regex, so the slashes in the group name are literal; the trailing slash
 * stops `hutch-handler` from also matching `hutch-handler-role`.
 */
function originClause(params: { logGroupName: string; match: "like" | "not like" }): string {
	return `| filter @logStream ${params.match} "${params.logGroupName}/"`;
}

/**
 * Which Lambdas legitimately emit the `subscriptions` stream, so the
 * state-changes widget can name its origins instead of excluding one.
 *
 * It used to read `not like "hutch-handler/"` — correct when hutch and the
 * subscription Lambdas were the only things in the analytics group, and silently
 * wrong the moment anything else forwards. An excluding filter admits every
 * origin nobody thought about, so each new project would have been swept into a
 * widget about subscription state with no code change and no failure.
 *
 * Keyed off LOG_GROUPS — whose keys events.ts pins to LAMBDA_NAMES' — so adding
 * a Lambda is a compile error here until somebody decides. `undefined` is the
 * answer for most of them; the point is that it is an answer, not a default.
 */
const SUBSCRIPTION_EVENT_EMITTERS = {
	// Emits checkout events on this stream, but this widget is about the
	// Lambda-driven state machine, so it stays out — the exclusion this record
	// replaces existed for exactly this one case.
	hutchHandler: undefined,
	subscriptionEvents: LOG_GROUPS.subscriptionEvents,
	sendTrialFeedbackEmail: LOG_GROUPS.sendTrialFeedbackEmail,
} as const satisfies Record<keyof typeof LOG_GROUPS, string | undefined>;

type SubscriptionEventOrigin = Exclude<
	(typeof SUBSCRIPTION_EVENT_EMITTERS)[keyof typeof SUBSCRIPTION_EVENT_EMITTERS],
	undefined
>;

/** The origins the state-changes widget accepts: every emitter that named a log
 * group. Holds the values, not the keys, so no cast is needed to index back. */
const SUBSCRIPTION_EVENT_ORIGINS: readonly string[] = Object.values(
	SUBSCRIPTION_EVENT_EMITTERS,
).filter((logGroup): logGroup is SubscriptionEventOrigin => logGroup !== undefined);

/** An OR of `like` clauses, so only the named origins can appear. */
function anyOriginClause(logGroupNames: readonly string[]): string {
	assert(logGroupNames.length > 0, "anyOriginClause needs at least one origin");
	const legs = logGroupNames.map((name) => `@logStream like "${name}/"`).join(" or ");
	return `| filter (${legs})`;
}

/**
 * The authenticated reader permalink, as a Logs Insights regex literal. Derived
 * from READLIST_PATH so it cannot drift from the mount point the path is built
 * from — the previous hand-written pattern matched `/<id>/view`, one segment
 * short of the real `/queue/<id>/view`, so the widget silently plotted nothing.
 */
const READER_VIEW_PATH_PATTERN = `/^${READLIST_PATH.replaceAll("/", "\\/")}\\/[^\\/]+\\/view$/`;

const READER_SAVE_SURFACES = [SAVE_SURFACES.readerView, SAVE_SURFACES.readerViewEnd] as const;

function readerSaveSurfaceClause(): string {
	const list = READER_SAVE_SURFACES.map((surface) => `"${surface}"`).join(", ");
	return `(surface in [${list}] or not ispresent(surface))`;
}

export function buildAnalyticsDashboardBody(deps: BuildAnalyticsDashboardDeps): DashboardBody {
	const { region, hutchLogGroupName, analyticsLogGroupName, errorsLogGroupName } = deps;
	const exclude = excludeNonAudienceClauses(deps);
	const widgets: DashboardWidget[] = [];

	/** Every analytics widget reads the single never-expire destination group. The
	 * forwarder has already merged both frontends' (app + blog) analytics lines
	 * into it, so an audience query still spans every frontend while scanning only
	 * analytics bytes. Widgets that need a single frontend re-scope by origin via
	 * `originClause` rather than by log group. */
	const analyticsSource = [analyticsLogGroupName];

	// --- Traffic + Audience ---

	widgets.push(
		logWidget({
			region,
			title: "Pageviews by utm_source (%)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, utm_source",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				...exclude,
				"| filter ispresent(utm_source) and utm_source != \"\"",
				"| stats count(*) as visits by utm_source",
				"| sort visits desc",
				"| limit 10",
			].join(" "),
			x: 0, y: 0, width: 12, height: 8,
			view: "pie",
		}),
		logWidget({
			region,
			title: "Top Referrers",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, referrer_host",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				...exclude,
				"| filter ispresent(referrer_host) and referrer_host != \"\"",
				"| stats count(*) as visits by referrer_host",
				"| sort visits desc",
				"| limit 10",
			].join(" "),
			x: 12, y: 0, width: 12, height: 8,
			view: "pie",
		}),
		logWidget({
			region,
			title: "Pageviews by Source / Medium / Content (%)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, utm_source, utm_medium, utm_content, concat(utm_source, \" / \", coalesce(utm_medium, \"-\"), \" / \", coalesce(utm_content, \"-\")) as utm_path",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				...exclude,
				"| filter ispresent(utm_source) and utm_source != \"\"",
				"| stats count(*) as visits by utm_path",
				"| sort visits desc",
				"| limit 10",
			].join(" "),
			x: 0, y: 8, width: 12, height: 8,
			view: "pie",
		}),
		logWidget({
			region,
			title: "Distinct Visitors per Day",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, visitor_hash",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				"| filter ispresent(visitor_hash)",
				...exclude,
				"| stats count_distinct(visitor_hash) as visitors by bin(1d)",
			].join(" "),
			x: 12, y: 8, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Distinct Authenticated Readers per Day — articles marked read, and opened in the reader first",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, visitor_hash",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.articleRead}"`,
				...exclude,
				"| stats count_distinct(user_id) as authenticated_unique_readers, count(*) as articles_marked_read, sum(opened_in_reader) as opened_in_reader_first by bin(1d)",
			].join(" "),
			x: 0, y: 16, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Reader Opens per Day",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, visitor_hash, path, is_authenticated",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				// Insurance: the reader-view path only exists on the app. Scoping to
				// hutch origin keeps a future blog path collision out of the count.
				originClause({ logGroupName: hutchLogGroupName, match: "like" }),
				"| filter ispresent(visitor_hash)",
				...exclude,
				"| filter is_authenticated",
				`| filter path like ${READER_VIEW_PATH_PATTERN}`,
				"| stats count_distinct(visitor_hash) as reader_opens by bin(1d)",
			].join(" "),
			x: 12, y: 16, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Pageviews — UTM detail (all params)",
			logGroupNames: analyticsSource,
			query: [
				"fields coalesce(utm_source, \"(none)\") as source, coalesce(utm_medium, \"(none)\") as medium, coalesce(utm_campaign, \"(none)\") as campaign, coalesce(utm_content, \"(none)\") as content",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				...exclude,
				"| filter ispresent(utm_source) or ispresent(utm_medium) or ispresent(utm_campaign) or ispresent(utm_content)",
				"| stats count(*) as visits by source, medium, campaign, content",
				"| sort visits desc",
				"| limit 50",
			].join(" "),
			x: 0, y: 24, width: 24, height: 8,
			view: "table",
		}),
	);

	// --- Conversions ---

	widgets.push(
		logWidget({
			region,
			title: "Conversions by Source (unique users)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, coalesce(utm_source, referrer_host, \"direct\") as source",
				`| filter stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}"`,
				...exclude,
				"| stats count_distinct(user_id) as unique_users by source",
				"| sort unique_users desc",
				"| limit 20",
			].join(" "),
			x: 0, y: 32, width: 12, height: 8,
			view: "pie",
		}),
		logWidget({
			region,
			title: "Conversions by Source × Tier",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, coalesce(utm_source, referrer_host, \"direct\") as source, tier",
				`| filter stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}"`,
				...exclude,
				"| stats count_distinct(user_id) as unique_users by source, tier",
				"| sort unique_users desc",
				"| limit 30",
			].join(" "),
			x: 12, y: 32, width: 12, height: 8,
			view: "table",
		}),
		logWidget({
			region,
			title: "Recent Conversions",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, method, tier, oauth_client_id, homepage_variant, utm_source, utm_medium, utm_campaign, utm_content, referrer_host, landing_path, first_seen_at",
				`| filter stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}"`,
				...exclude,
				"| sort @timestamp desc",
				"| limit 50",
			].join(" "),
			x: 0, y: 40, width: 24, height: 8,
			view: "table",
		}),
	);

	// --- Imports + Medium ---

	widgets.push({
		type: "metric",
		x: 0, y: 48, width: 6, height: 4,
		properties: {
			region,
			title: "Imports completed (CloudWatch metric since 2026-05-18)",
			metrics: [[METRICS.importsCompleted.namespace, METRICS.importsCompleted.name, { stat: "Sum" }]],
			period: 86400,
			stat: "Sum",
			view: "singleValue",
			sparkline: true,
			setPeriodToTimeRange: true,
		},
	});

	widgets.push(
		/**
		 * Counts inbound pageviews where the Medium `source=post_page-----<id>`
		 * parameter is present, grouped by post id. The middleware extracts
		 * the id into `medium_post_id`. To resolve an id back to a post, open
		 * https://medium.com/p/<id>. Scoped to hutch origin: the blog runs the same
		 * middleware and also emits `medium_post_id`, so without this the shared
		 * analytics group would fold blog clicks into the app's Medium totals.
		 */
		logWidget({
			region,
			title: "Top Medium Posts by Clicks",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, medium_post_id",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				originClause({ logGroupName: hutchLogGroupName, match: "like" }),
				"| filter ispresent(medium_post_id) and medium_post_id != \"\"",
				...exclude,
				"| stats count(*) as clicks by medium_post_id",
				"| sort clicks desc",
				"| limit 10",
			].join(" "),
			x: 6, y: 48, width: 12, height: 4,
			view: "pie",
		}),
		/** Stacked counts of acquire events vs import_committed surface
		 *  silent acquire→commit failures (acquired but never committed). */
		logWidget({
			region,
			title: "Import acquire → commit funnel per day",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, event",
				`| filter stream = "${STREAMS.analytics}"`,
				`| filter event in ["${ANALYTICS_EVENTS.importUploaded}", "${ANALYTICS_EVENTS.importFromUrlAcquired}", "${ANALYTICS_EVENTS.importCommitted}"]`,
				...exclude,
				"| stats count(*) as imports by bin(1d), event",
			].join(" "),
			x: 0, y: 52, width: 24, height: 6,
			view: "timeSeries",
		}),
	);

	// --- Subscriptions ---

	widgets.push(
		logWidget({
			region,
			title: "Trial-end charge outcomes per day",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, event",
				`| filter stream = "${STREAMS.subscriptions}"`,
				`| filter event in ["${SUBSCRIPTION_EVENTS.chargeSucceeded}", "${SUBSCRIPTION_EVENTS.chargeFailed}"]`,
				...exclude,
				"| stats count(*) as charges by bin(1d), event",
			].join(" "),
			x: 0, y: 58, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Cancellations by reason",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, reason",
				`| filter stream = "${STREAMS.subscriptions}" and event = "${SUBSCRIPTION_EVENTS.cancelled}"`,
				...exclude,
				"| stats count(*) as cancels by reason",
				"| sort cancels desc",
			].join(" "),
			x: 12, y: 58, width: 12, height: 8,
			view: "pie",
		}),
		logWidget({
			region,
			title: "Recent subscription state-changes",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, event, user_id, subscription_id, reason",
				`| filter stream = "${STREAMS.subscriptions}"`,
				// Names its origins rather than excluding hutch's: an excluding filter
				// admits every origin nobody thought about, and the analytics group now
				// receives lines from every project in the fleet.
				anyOriginClause(SUBSCRIPTION_EVENT_ORIGINS),
				...exclude,
				"| sort @timestamp desc",
				"| limit 50",
			].join(" "),
			x: 0, y: 66, width: 24, height: 8,
			view: "table",
		}),
	);

	// --- View ("try the reader") funnel ---
	// Driven by the explicit view_opened / view_save_intent events. Counting
	// distinct visitor_id makes the funnel joinable to user_created, which also
	// carries visitor_id.

	widgets.push(
		logWidget({
			region,
			title: "Reader Tries per Day (anonymous, distinct visitors)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, visitor_id",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewOpened}"`,
				"| filter is_authenticated = 0 and ispresent(visitor_id)",
				...exclude,
				"| stats count_distinct(visitor_id) as reader_tries by bin(1d)",
			].join(" "),
			x: 0, y: 74, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Try → Save-intent (reader CTAs only) → Signup (unique visitors by event)",
			logGroupNames: analyticsSource,
			query: [
				"fields visitor_id",
				`| filter (stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewOpened}") or (stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewSaveIntent}" and ${readerSaveSurfaceClause()}) or (stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}")`,
				"| filter ispresent(visitor_id)",
				...exclude,
				"| stats count_distinct(visitor_id) as visitors by event",
				"| sort visitors desc",
			].join(" "),
			x: 12, y: 74, width: 12, height: 8,
			view: "bar",
		}),
	);

	// --- Internal clicks ("where do readers click most") ---
	// Driven by the `click` event the analytics middleware emits for any request
	// carrying utm_medium=internal — including HTMX-boosted links and POST
	// actions that never appear as pageviews. utm_source is the section and
	// utm_content the element.

	widgets.push(
		logWidget({
			region,
			title: "Internal clicks by section / element",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, coalesce(utm_source, \"-\") as section, coalesce(utm_content, \"-\") as element",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.click}"`,
				...exclude,
				"| stats count(*) as clicks by section, element",
				"| sort clicks desc",
				"| limit 50",
			].join(" "),
			x: 0, y: 82, width: 24, height: 8,
			view: "table",
		}),
	);

	// --- Save funnel ---
	// Driven by the enriched view_save_intent event. content_class is derived
	// from the article's own domain (never the referrer). coalesce() folds
	// pre-enrichment events — which carried no surface/outcome and were all
	// anonymous reader saves — into the reader_view / prompted_to_sign_up
	// buckets so historical data still reads correctly.
	// Aliased to `save_client`, not `client`: Logs Insights drops the column
	// when `coalesce(x, …) as x` self-aliases a field absent from every record
	// in range — which is all history before this event carried one.

	widgets.push(
		logWidget({
			region,
			title: "Save-intent by surface × client × content class",
			logGroupNames: analyticsSource,
			query: [
				`fields coalesce(surface, "${SAVE_SURFACES.readerView}") as surface, coalesce(client, "unclassified") as save_client, coalesce(content_class, "unclassified") as content_class`,
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewSaveIntent}"`,
				...exclude,
				"| stats count(*) as saves by surface, save_client, content_class",
				"| sort saves desc",
				"| limit 50",
			].join(" "),
			x: 0, y: 90, width: 12, height: 8,
			view: "table",
		}),
		logWidget({
			region,
			title: "Save-intent by content class (own vs third-party, %)",
			logGroupNames: analyticsSource,
			query: [
				"fields coalesce(content_class, \"unclassified\") as content_class",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewSaveIntent}"`,
				...exclude,
				"| stats count(*) as saves by content_class",
				"| sort saves desc",
			].join(" "),
			x: 12, y: 90, width: 12, height: 8,
			view: "pie",
		}),
		logWidget({
			region,
			title: "Anonymous reader save prompts (reader_view, pre-surface history)",
			logGroupNames: analyticsSource,
			query: [
				`fields coalesce(outcome, "${SAVE_OUTCOMES.promptedToSignUp}") as outcome`,
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewSaveIntent}"`,
				`| filter ${readerSaveSurfaceClause()} and is_authenticated = 0`,
				...exclude,
				"| stats count(*) as attempts by outcome",
				"| sort attempts desc",
			].join(" "),
			x: 0, y: 98, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Save errors by surface (view_save_intent outcome=error)",
			logGroupNames: analyticsSource,
			query: [
				`fields coalesce(surface, "${SAVE_SURFACES.readerView}") as surface`,
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewSaveIntent}" and outcome = "${SAVE_OUTCOMES.error}"`,
				...exclude,
				"| stats count(*) as save_errors by surface",
				"| sort save_errors desc",
			].join(" "),
			x: 12, y: 162, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Anonymous save-intent by device class / browser",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, concat(coalesce(device_class, \"unclassified\"), \" / \", coalesce(browser, \"-\")) as device_browser",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewSaveIntent}" and is_authenticated = 0`,
				...exclude,
				"| stats count(*) as save_intents by device_browser",
				"| sort save_intents desc",
				"| limit 10",
			].join(" "),
			x: 12, y: 170, width: 12, height: 8,
			view: "bar",
		}),
	);

	// --- Summary (TL;DR) engagement ---
	// Driven by the summary_toggled event the internal reader's beacon emits on
	// every TL;DR open/close. Counting by state distinguishes deliberate opens
	// from dismissals because the internal reader ships the TL;DR collapsed by default.

	widgets.push(
		logWidget({
			region,
			title: "TL;DR toggles by state (open vs closed)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, state",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.summaryToggled}"`,
				...exclude,
				"| stats count(*) as toggles by state",
				"| sort toggles desc",
			].join(" "),
			x: 12, y: 98, width: 12, height: 8,
			view: "bar",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Highlights created / deleted",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, event, action",
				`| filter stream = "${STREAMS.analytics}" and (event = "${ANALYTICS_EVENTS.highlightCreated}" or event = "${ANALYTICS_EVENTS.highlightDeleted}" or event = "${ANALYTICS_EVENTS.highlightNoteSaved}")`,
				...exclude,
				"| stats count(*) as highlights by event, action, bin(1d)",
			].join(" "),
			x: 0, y: 106, width: 12, height: 8,
			view: "timeSeries",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Highlights by origin: creates and quick deletes",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, event, origin, highlight_id",
				`| filter stream = "${STREAMS.analytics}"`,
				`| filter event in ["${ANALYTICS_EVENTS.highlightCreated}", "${ANALYTICS_EVENTS.highlightDeleted}"]`,
				...exclude,
				"| fields toMillis(@timestamp) as ms",
				"| stats earliest(origin) as first_origin, count(*) as events, max(ms) - min(ms) as lifeMs by highlight_id",
				"| filter ispresent(first_origin)",
				"| stats count(*) as creates, sum(events = 2 and lifeMs < 30000) as quickDeletes by first_origin",
			].join(" "),
			x: 12,
			y: 106,
			width: 12,
			height: 8,
			view: "table",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Highlights opened per day, by where they were clicked",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, origin",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.highlightOpened}"`,
				...exclude,
				"| stats count(*) as opened by origin, bin(1d)",
			].join(" "),
			x: 12, y: 114, width: 12, height: 8,
			view: "timeSeries",
		}),
	);

	widgets.push({
		type: "metric",
		x: 0, y: 114, width: 12, height: 8,
		properties: {
			region,
			title: "Highlights re-anchored after a recrawl — anchored, moved, orphaned per day",
			metrics: [
				[METRICS.highlightsAnchored.namespace, METRICS.highlightsAnchored.name, { stat: "Sum" }],
				[METRICS.highlightsMoved.namespace, METRICS.highlightsMoved.name, { stat: "Sum" }],
				[METRICS.highlightsOrphaned.namespace, METRICS.highlightsOrphaned.name, { stat: "Sum" }],
			],
			period: 86400,
			stat: "Sum",
			view: "timeSeries",
		},
	});

	// --- Audience device mix ---
	// Which devices the audience actually uses. Driven by device_class on the
	// pageview event, which spans every visitor, not just the small
	// authenticated-reader cohort article_read carries a device_class for.
	// ispresent(device_class) excludes pageviews logged before the field
	// shipped; device_class != "other" drops the no-User-Agent bucket so the
	// mix reads as real devices, not a phantom "other" slice. Caveat: an iPad in Safari's default desktop mode
	// sends a Mac User-Agent and counts as desktop — a UA-only limitation that
	// undercounts tablets.
	// The pie's slices are the composite device_class / browser key (mirroring the
	// Source / Medium / Content pie): coalesce(browser, "-") folds pageviews logged
	// before the browser field shipped into a visible "<device> / -" slice rather
	// than dropping them, and | limit 10 caps the raised cardinality (devices ×
	// browsers) to the top slices, matching the UTM-path pie.

	widgets.push(
		logWidget({
			region,
			title: "Pageviews by device class / browser (%)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, device_class, browser, concat(device_class, \" / \", coalesce(browser, \"-\")) as device_browser",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				...exclude,
				"| filter ispresent(device_class) and device_class != \"other\"",
				"| stats count(*) as pageviews by device_browser",
				"| sort pageviews desc",
				"| limit 10",
			].join(" "),
			x: 0, y: 122, width: 12, height: 8,
			view: "pie",
		}),
		logWidget({
			region,
			title: "Distinct visitors by device class per day",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, visitor_hash, device_class",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				"| filter ispresent(visitor_hash) and ispresent(device_class) and device_class != \"other\"",
				...exclude,
				"| stats count_distinct(visitor_hash) as visitors by device_class, bin(1d)",
			].join(" "),
			x: 12, y: 122, width: 12, height: 8,
			view: "timeSeries",
		}),
	);

	// --- Errors ---
	// A standing table of the most recent error output across the WHOLE fleet, so
	// surfacing "the latest logError occurrences" is a live view rather than an
	// ad-hoc Logs Insights query.
	//
	// It reads one group, not a list of them, and that is the point. Logs Insights
	// caps a query at 50 log groups (verified: 51 returns "Too many log groups
	// specified") and the account holds 71, so the previous enumerating form could
	// not cover the fleet even in principle — and what it omitted was invisible
	// rather than an error. The forwarder funnels every source group's error output
	// into ERRORS_LOG_GROUP, so a project that has never been heard of is covered
	// the moment it creates a Lambda.
	//
	// @logStream carries the origin as `<sourceGroup>/<sourceStream>`, replacing the
	// `source` field the old per-group form leaned on. coalesce(message, reason)
	// folds the human-readable detail from the logError and parse-error shapes into
	// a single column.
	//
	// There is deliberately NO `filter` clause. Membership of this log group IS the
	// filter: the forwarder classifies each line and writes only what it routed to
	// the errors funnel, so re-testing `level = "ERROR"` here would apply the
	// per-source-group logic to an already-classified stream.
	//
	// That is not theoretical. The filter this replaces matched nothing in
	// production: a Lambda-Text line carries its level in the preamble
	// (`<ts>\t<reqId>\tERROR\t<json>`), and `extractJsonPayload` strips that
	// preamble so Logs Insights can discover the JSON fields this table displays.
	// The stored line therefore has no `level` field and no "ERROR" substring —
	// the classifier saw the level, the widget could not, and every forwarded error
	// was invisible while the funnel filled correctly underneath it.
	widgets.push(
		logWidget({
			region,
			title: "Recent errors (logError + parse-errors, whole fleet)",
			logGroupNames: [errorsLogGroupName],
			query: [
				"fields @timestamp, level, @logStream as origin, url, coalesce(message, reason) as detail, @message, stack",
				"| sort @timestamp desc",
				"| limit 100",
			].join(" "),
			x: 0, y: 130, width: 24, height: 8,
			view: "table",
		}),
	);

	// --- Homepage ---
	// The denominator is `visitor_id` (the sticky first-party cookie identity the
	// conversion also carries), not `visitor_hash` (a salted IP hash that collapses
	// people behind shared NAT and is not the id a signup joins on).

	const homepageExperiments = [campaignTag(HOMEPAGE_SPLIT)]
		.map((experiment) => `"${experiment}"`).join(", ");
	const homepageExposureFilter = `(experiment in [${homepageExperiments}])`;
	const homepageArmSlugs = HOMEPAGE_SPLIT.variants.map(({ slug }) => `"${slug}"`).join(", ");

	widgets.push(
		logWidget({
			region,
			title: "Homepage — distinct visitors and landings by version",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, visitor_id, coalesce(experiment_variant, utm_content) as version",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}" and ${homepageExposureFilter}`,
				...exclude,
				"| stats count_distinct(visitor_id) as visitors, count(*) as landings by version",
				"| sort visitors desc",
			].join(" "),
			x: 0, y: 138, width: 12, height: 8,
			view: "bar",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Homepage — visitors, and signups whose first page was the homepage",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, visitor_id",
				`| filter (stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}" and ${homepageExposureFilter}) or (stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}" and landing_path = "/")`,
				...exclude,
				"| filter ispresent(visitor_id)",
				"| stats count_distinct(visitor_id) as visitors by event",
				"| sort visitors desc",
			].join(" "),
			x: 0, y: 178, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Signups by landing path × tier",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, coalesce(landing_path, \"(none)\") as landing, tier",
				`| filter stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}"`,
				...exclude,
				"| stats count_distinct(user_id) as signups by landing, tier",
				"| sort signups desc",
			].join(" "),
			x: 12, y: 178, width: 12, height: 8,
			view: "table",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Homepage — assigned visitors vs signups by arm",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, visitor_id, coalesce(experiment_variant, homepage_variant) as arm",
				`| filter (stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}" and experiment = "${campaignTag(HOMEPAGE_SPLIT)}") or (stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}" and ispresent(homepage_variant))`,
				...exclude,
				`| filter arm in [${homepageArmSlugs}]`,
				"| filter ispresent(visitor_id)",
				"| stats count_distinct(visitor_id) as visitors by arm, event",
				"| sort arm asc",
			].join(" "),
			x: 0, y: 186, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Signups by homepage arm × tier",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, homepage_variant as arm, tier",
				`| filter stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}" and ispresent(homepage_variant)`,
				...exclude,
				`| filter arm in [${homepageArmSlugs}]`,
				"| stats count_distinct(user_id) as signups by arm, tier",
				"| sort signups desc",
			].join(" "),
			x: 12, y: 186, width: 12, height: 8,
			view: "table",
		}),
	);

	// --- Blog traffic ---
	// The blog Lambda's pageviews now land in the shared analytics group alongside
	// the app's, so this table re-scopes to blog origin via @logStream and ranks
	// the most visited blog paths.

	widgets.push(
		logWidget({
			region,
			title: "Blog pageviews by path",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, path",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}"`,
				originClause({ logGroupName: BLOG_SITE_LOG_GROUP, match: "like" }),
				...exclude,
				"| stats count(*) as pageviews by path",
				"| sort pageviews desc",
				"| limit 25",
			].join(" "),
			x: 12, y: 138, width: 12, height: 8,
			view: "table",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Email signup form outcomes",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, outcome",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.signupAttempted}"`,
				...exclude,
				"| stats count(*) as attempts by outcome",
				"| sort attempts desc",
			].join(" "),
			x: 0, y: 146, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Email signup form outcomes per day",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, outcome",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.signupAttempted}"`,
				...exclude,
				"| stats count(*) as attempts by bin(1d), outcome",
			].join(" "),
			x: 12, y: 146, width: 12, height: 8,
			view: "timeSeries",
		}),
	);

	// --- Checkout funnel ---

	const checkoutFunnelFilter = [
		`| filter stream = "${STREAMS.subscriptions}"`,
		`| filter event in ["${SUBSCRIPTION_EVENTS.checkoutStarted}", "${SUBSCRIPTION_EVENTS.checkoutCompleted}", "${SUBSCRIPTION_EVENTS.checkoutReturnFailed}"]`,
	];

	widgets.push(
		logWidget({
			region,
			title: "Checkout funnel per day",
			logGroupNames: analyticsSource,
			// Distinct users, not raw counts: checkout_started fires once per Upgrade
			// click, so abandon-and-retry would inflate the conversion denominator.
			query: [
				"fields @timestamp, event",
				...checkoutFunnelFilter,
				...exclude,
				"| stats count_distinct(user_id) as users, count(*) as events by bin(1d), event",
			].join(" "),
			x: 0, y: 154, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Checkout funnel detail (variant / reason)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, event, variant, reason",
				...checkoutFunnelFilter,
				...exclude,
				`| stats count(*) as n by event, coalesce(variant, reason, "-") as detail`,
				"| sort n desc",
			].join(" "),
			x: 12, y: 154, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Conversions per day — real charges vs $0 trial captures",
			logGroupNames: analyticsSource,
			// A completed checkout is not necessarily revenue: a trial-preserving
			// checkout captures a card for $0 (paid_now:false). A saved-card
			// resubscribe charges immediately and never touches Stripe Checkout, so it
			// has no checkout_started/completed pair and is counted on its own event.
			query: [
				"fields @timestamp, event, paid_now",
				`| filter stream = "${STREAMS.subscriptions}"`,
				`| filter event in ["${SUBSCRIPTION_EVENTS.checkoutCompleted}", "${SUBSCRIPTION_EVENTS.resubscribeCompleted}"]`,
				...exclude,
				"| stats count_distinct(user_id) as users by bin(1d), event, paid_now",
			].join(" "),
			x: 0, y: 162, width: 12, height: 8,
			view: "timeSeries",
		}),
	);

	// --- Connected AI assistants (MCP) ---

	widgets.push(
		logWidget({
			region,
			title: "Signups by OAuth client (consent-screen acquisition)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, coalesce(oauth_client_id, \"none\") as client, method, tier",
				`| filter stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}"`,
				...exclude,
				"| stats count(*) as signups by client, method, tier",
				"| sort signups desc",
				"| limit 50",
			].join(" "),
			x: 0, y: 202, width: 12, height: 8,
			view: "table",
		}),
	);

	// --- How far down the homepage readers get ---
	// A section that draws no clicks and a section nobody scrolled to look
	// identical in the click stream. The depth beacon separates them: it reports
	// the deepest point reached and the page's own height at the moment of
	// leaving, so `unseen_px` is the part of the page that never came into view.
	//
	// Both widgets exclude `navigated_onward` — a reader who clicked through to
	// another page stopped scrolling because they were done, not because the page
	// lost them, and averaging the two answers neither question.

	const leftTheSiteFilter = `stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageDepth}" and exit_kind = "${PAGE_EXIT_KINDS.leftSite}"`;

	widgets.push(
		logWidget({
			region,
			title: "Page depth — homepage pixels never seen by readers who left (median, p90)",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, unseen_px, seen_percent",
				`| filter ${leftTheSiteFilter}`,
				...exclude,
				"| stats count(*) as readers, median(unseen_px) as unseen_px_median, pct(unseen_px, 90) as unseen_px_p90, median(seen_percent) as seen_percent_median by bin(1d) as day",
				"| sort day asc",
			].join(" "),
			x: 0, y: 222, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Page depth — how far readers who left got, by device",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, device_class, seen_percent, unseen_px",
				`| filter ${leftTheSiteFilter}`,
				...exclude,
				"| stats count(*) as readers, median(seen_percent) as seen_percent_median, median(unseen_px) as unseen_px_median, max(page_height_px) as page_height_px by device_class",
				"| sort readers desc",
			].join(" "),
			x: 12, y: 222, width: 12, height: 8,
			view: "table",
		}),
	);

	const epubDownload = `event = "${ANALYTICS_EVENTS.click}" and utm_content = "${EPUB_DOWNLOAD_CONTENT}" and (utm_source = "reader" or utm_source = "view-article")`;

	widgets.push(
		logWidget({
			region,
			title: "EPUB downloads by device / OS / browser (human-shaped)",
			logGroupNames: analyticsSource,
			query: [
				`fields @timestamp, visitor_id, path, if(${epubDownload}, 1, 0) as is_download, if(${epubDownload} and utm_source = "reader", 1, 0) as is_owner_download`,
				`| filter stream = "${STREAMS.analytics}" and ((${epubDownload}) or event = "${ANALYTICS_EVENTS.viewOpened}" or event = "${ANALYTICS_EVENTS.pageview}")`,
				...exclude,
				"| filter ispresent(visitor_id) and ispresent(path)",
				`| fields if(is_download = 1, toMillis(@timestamp), 99999999999999) as download_ms, if(event = "${ANALYTICS_EVENTS.viewOpened}", toMillis(@timestamp), 99999999999999) as view_ms, if(is_download = 1, device_class, no_device) as click_device, if(is_download = 1, browser, no_browser) as click_browser, if(event = "${ANALYTICS_EVENTS.pageview}", device_class, no_device) as pageview_device, if(event = "${ANALYTICS_EVENTS.pageview}", browser, no_browser) as pageview_browser, if(is_download = 1, os_family, no_os) as click_os, if(event = "${ANALYTICS_EVENTS.pageview}", os_family, no_os) as pageview_os`,
				"| stats min(download_ms) as first_download_ms, min(view_ms) as first_view_ms, sum(is_download) as clicks, sum(is_owner_download) as owner_clicks, latest(click_device) as click_device_class, latest(click_browser) as click_browser_label, latest(pageview_device) as pageview_device_class, latest(pageview_browser) as pageview_browser_label, latest(click_os) as click_os_family, latest(pageview_os) as pageview_os_family by visitor_id, path",
				"| filter clicks > 0 and (owner_clicks > 0 or first_download_ms - first_view_ms > 1000)",
				'| fields coalesce(click_device_class, pageview_device_class, "unclassified") as device, coalesce(click_os_family, pageview_os_family, "unclassified") as os_label, coalesce(click_browser_label, pageview_browser_label, "unclassified") as browser_label, if(owner_clicks > 0, "reader", "view-article") as source',
				"| stats count(*) as downloads, count_distinct(visitor_id) as downloaders by device, os_label, browser_label, source",
				"| sort downloads desc",
			].join(" "),
			x: 0, y: 254, width: 12, height: 8,
			view: "table",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Queue digest — sends per day by kind",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, kind",
				`| filter stream = "${STREAMS.analytics}" and event = "${QUEUE_DIGEST_EVENTS.sent}"`,
				...exclude,
				"| stats count(*) as sends by bin(1d), kind",
			].join(" "),
			x: 0, y: 262, width: 24, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Queue digest — skipped users by reason × tier",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, reason, tier",
				`| filter stream = "${STREAMS.analytics}" and event = "${QUEUE_DIGEST_EVENTS.skipped}"`,
				...exclude,
				"| stats count_distinct(user_id) as users, count(*) as ticks by reason, tier",
				"| sort users desc",
			].join(" "),
			x: 0, y: 270, width: 12, height: 8,
			view: "table",
		}),
		logWidget({
			region,
			title: "Queue digest — signed-in email clicks by source / link",
			logGroupNames: analyticsSource,
			query: [
				'fields @timestamp, user_id, coalesce(utm_source, "-") as source, coalesce(utm_content, "-") as link',
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.emailClick}" and is_authenticated = 1`,
				...exclude,
				"| stats count(*) as clicks, count_distinct(user_id) as users by source, link",
				"| sort users desc",
				"| limit 50",
			].join(" "),
			x: 12, y: 270, width: 12, height: 8,
			view: "table",
		}),
		logWidget({
			region,
			title: "Queue digest — plans page views by terms",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, user_id, terms",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.plansPageViewed}"`,
				...exclude,
				"| stats count(*) as views, count_distinct(user_id) as users by terms",
				"| sort views desc",
			].join(" "),
			x: 0, y: 278, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Queue digest — unsubscribes by method × email kind",
			logGroupNames: analyticsSource,
			query: [
				'fields @timestamp, user_id, method, coalesce(kind, "untagged") as email_kind',
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.queueDigestUnsubscribed}"`,
				...exclude,
				"| stats count(*) as unsubscribes, count_distinct(user_id) as users by method, email_kind",
				"| sort users desc",
			].join(" "),
			x: 12, y: 278, width: 12, height: 8,
			view: "bar",
		}),
	);

	widgets.push(deepseekCostWidget({ region, y: 246 }));

	widgets.push(
		...Object.values(ANALYTICS_METRIC_FILTERS).map((filter, index) => ({
			type: "metric",
			x: index * 8, y: 374, width: 8, height: 4,
			properties: {
				region,
				title: filter.widgetTitle,
				metrics: [[ANALYTICS_METRIC_NAMESPACE, filter.metricName, { stat: "Sum" }]],
				period: 86400,
				stat: "Sum",
				view: "singleValue",
				sparkline: true,
				setPeriodToTimeRange: true,
			},
		})),
	);

	widgets.push(
		logWidget({
			region,
			title: "Save refusals by code × client",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, code, client, path, status",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.saveRefused}"`,
				"| stats count(*) as refusals by code, client, path",
				"| sort refusals desc",
				"| limit 40",
			].join(" "),
			x: 12, y: 202, width: 12, height: 8,
			view: "table",
		}),
	);

	const readerPublicClick = `stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.click}" and coalesce(utm_term, "") = "${CLICK_SURFACES.readerPublic}"`;
	const readerPublicSave = `stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.viewSaveIntent}" and coalesce(surface, "") = "${SAVE_SURFACES.readerView}"`;
	const readerPublicTouch = `((${readerPublicClick}) or (${readerPublicSave}))`;
	const readerPublicControl = `if(event = "${ANALYTICS_EVENTS.viewSaveIntent}", "save", coalesce(utm_content, "-"))`;

	widgets.push(
		logWidget({
			region,
			title: "Public reader controls: clicks and visitors per control (save = save intents)",
			logGroupNames: analyticsSource,
			query: [
				`fields @timestamp, visitor_id, ${readerPublicControl} as control`,
				`| filter (${readerPublicClick}) or (${readerPublicSave})`,
				...exclude,
				"| filter ispresent(visitor_id)",
				"| stats count(*) as visitor_clicks, sum(is_authenticated) as visitor_signed_in_clicks by control, visitor_id",
				"| stats sum(visitor_clicks) as clicks, sum(visitor_signed_in_clicks) as signed_in_clicks, count(*) as visitors by control",
				"| sort clicks desc",
				"| limit 50",
			].join(" "),
			x: 0, y: 230, width: 12, height: 8,
			view: "table",
		}),
		logWidget({
			region,
			title: "Public reader controls: anonymous visitors by first control touched, and signups after it",
			logGroupNames: analyticsSource,
			query: [
				`fields @timestamp, visitor_id, if(${readerPublicTouch}, 1, 0) as is_touch, if(${readerPublicTouch}, ${readerPublicControl}, no_control) as control, if(${readerPublicTouch}, toMillis(@timestamp), 99999999999999) as touch_ms, if(event = "${CONVERSION_EVENTS.userCreated}", toMillis(@timestamp), 0) as signup_ms`,
				`| filter stream = "${STREAMS.analytics}" or (stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}")`,
				...exclude,
				"| filter ispresent(visitor_id)",
				"| filter is_touch = 0 or coalesce(is_authenticated, 0) = 0",
				"| stats earliest(control) as first_control, sum(is_touch) as touches, count(*) as visitor_events, min(touch_ms) as first_touch_ms, max(signup_ms) as last_signup_ms by visitor_id",
				"| filter touches > 0",
				"| stats count(*) as visitors, sum(last_signup_ms > first_touch_ms) as signed_up_after, sum(visitor_events = touches) as touch_only_visitors by first_control",
				"| sort visitors desc",
			].join(" "),
			x: 12, y: 230, width: 12, height: 8,
			view: "table",
		}),
	);

	widgets.push(
		{
			type: "metric",
			x: 0, y: 238, width: 6, height: 4,
			properties: {
				region,
				title: "Gmail filter rewrites that failed",
				metrics: [[GMAIL_METRIC_NAMESPACE, GMAIL_FILTER_REWRITE_FAILED_METRIC, { stat: "Sum" }]],
				period: 86400,
				stat: "Sum",
				view: "singleValue",
				sparkline: true,
				setPeriodToTimeRange: true,
			},
		},
		{
			type: "metric",
			x: 6, y: 238, width: 6, height: 4,
			properties: {
				region,
				title: "Gmail forwarding confirmations that failed",
				metrics: [
					[GMAIL_METRIC_NAMESPACE, GMAIL_FORWARDING_CONFIRM_FAILED_METRIC, { stat: "Sum" }],
				],
				period: 86400,
				stat: "Sum",
				view: "singleValue",
				sparkline: true,
				setPeriodToTimeRange: true,
			},
		},
	);

	widgets.push(
		logWidget({
			region,
			title: "Gmail terminal failures by reason",
			logGroupNames: [errorsLogGroupName],
			query: [
				"fields @timestamp, event, reason",
				`| filter event = "${GMAIL_FILTER_REWRITE_FAILED_EVENT}" or event = "${GMAIL_FORWARDING_CONFIRM_FAILED_EVENT}"`,
				"| stats count(*) as failures by event, reason",
				"| sort failures desc",
				"| limit 20",
			].join(" "),
			x: 12, y: 238, width: 12, height: 8,
			view: "table",
		}),
	);

	const crawlLimitSeen = `event = "${ANALYTICS_EVENTS.viewCrawlLimited}"`;
	const crawlLimitClick = (content: string) =>
		`event = "${ANALYTICS_EVENTS.click}" and utm_source = "${VIEW_CRAWL_LIMIT_SOURCE}" and utm_content = "${content}"`;
	widgets.push(
		logWidget({
			region,
			title: "Public save limit: visitors shown the create-account screen, who clicked, and signups after it",
			logGroupNames: analyticsSource,
			query: [
				`fields @timestamp, visitor_id, if(${crawlLimitSeen}, 1, 0) as is_seen, if(${crawlLimitClick("signup")}, 1, 0) as is_signup_click, if(${crawlLimitClick("login")}, 1, 0) as is_login_click, if(${crawlLimitSeen}, toMillis(@timestamp), 99999999999999) as seen_ms, if(event = "${CONVERSION_EVENTS.userCreated}", toMillis(@timestamp), 0) as signup_ms`,
				`| filter (stream = "${STREAMS.analytics}" and (${crawlLimitSeen} or utm_source = "${VIEW_CRAWL_LIMIT_SOURCE}")) or (stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}")`,
				...exclude,
				"| filter ispresent(visitor_id)",
				"| stats sum(is_seen) as screens, sum(is_signup_click) as signup_clicks, sum(is_login_click) as login_clicks, min(seen_ms) as first_seen_ms, max(signup_ms) as last_signup_ms by visitor_id",
				"| filter screens > 0",
				"| stats sum(screens) as screens_shown, count(*) as visitors_shown, sum(signup_clicks > 0) as visitors_clicked_create_account, sum(login_clicks > 0) as visitors_clicked_log_in, sum(last_signup_ms > first_seen_ms) as signups_after_screen",
			].join(" "),
			x: 0, y: 328, width: 24, height: 6,
			view: "table",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Checkout by source and offer",
			logGroupNames: analyticsSource,
			query: [
				`filter stream = "${STREAMS.subscriptions}" and event in ["${SUBSCRIPTION_EVENTS.checkoutStarted}","${SUBSCRIPTION_EVENTS.checkoutCompleted}"]`,
				...exclude,
				'| stats count_distinct(user_id) as users by event, coalesce(entry_source, "-") as source, coalesce(offer, "-") as offer_applied',
			].join(" "),
			x: 0, y: 334, width: 12, height: 8,
			view: "table",
		}),
		logWidget({
			region,
			title: "Activation threshold by signup client",
			logGroupNames: analyticsSource,
			query: [
				`filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.activationThresholdReached}"`,
				...exclude,
				'| stats count_distinct(user_id) as users, avg(hours_since_signup) as avg_hours by coalesce(oauth_client_id, "web/email") as client',
			].join(" "),
			x: 12, y: 334, width: 12, height: 8,
			view: "bar",
		}),
		logWidget({
			region,
			title: "Trial emails sent per day by kind",
			logGroupNames: analyticsSource,
			query: [
				`filter stream = "${STREAMS.analytics}" and event = "${LIFECYCLE_EMAIL_EVENTS.sent}"`,
				...exclude,
				"| stats count(*) as sends by bin(1d), kind",
			].join(" "),
			x: 0, y: 342, width: 12, height: 8,
			view: "timeSeries",
		}),
		logWidget({
			region,
			title: "Keep offer shown vs clicked",
			logGroupNames: analyticsSource,
			query: [
				`filter stream = "${STREAMS.analytics}" and event in ["${ANALYTICS_EVENTS.keepOfferShown}","${ANALYTICS_EVENTS.keepOfferClicked}"]`,
				...exclude,
				"| stats count_distinct(user_id) as users by event, surface",
			].join(" "),
			x: 12, y: 342, width: 12, height: 8,
			view: "table",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Logged-out highlights: kept, limit reached, handed over, claimed",
			logGroupNames: analyticsSource,
			query: [
				`filter stream = "${STREAMS.analytics}" and event in ["${ANALYTICS_EVENTS.viewHighlight}","${ANALYTICS_EVENTS.viewHighlightsHandedOver}","${ANALYTICS_EVENTS.viewHighlightsClaimed}"]`,
				...exclude,
				"| stats count(*) as events, sum(highlights) as handedOver, sum(created) as created, sum(dropped) as dropped by event, action, bin(1d)",
			].join(" "),
			x: 0, y: 350, width: 24, height: 8,
			view: "table",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Highlights copied per day, by surface",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, event, action, surface",
				`| filter stream = "${STREAMS.analytics}" and (event = "${ANALYTICS_EVENTS.highlightCopied}" or (event = "${ANALYTICS_EVENTS.viewHighlight}" and action = "copied"))`,
				...exclude,
				'| fields coalesce(surface, "view") as copiedOn',
				"| stats count(*) as copied by copiedOn, bin(1d)",
			].join(" "),
			x: 0, y: 358, width: 12, height: 8,
			view: "timeSeries",
		}),
	);

	widgets.push(
		logWidget({
			region,
			title: "Highlights shared per day, by method",
			logGroupNames: analyticsSource,
			query: [
				"fields @timestamp, method",
				`| filter stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.highlightShared}"`,
				...exclude,
				"| stats count(*) as shared by method, bin(1d)",
			].join(" "),
			x: 12, y: 358, width: 12, height: 8,
			view: "timeSeries",
		}),
	);

	// A campaign query string alone can also arrive on a returning browser.
	// A pasted link is direct, so paid results also require the referring host.
	const campaign = 'utm_source = "meta" and utm_medium = "paid_social" and utm_campaign = "epub_01"';
	const landing = `stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.pageview}" and meta_epub_candidate = 1 and path = "/article-to-epub" and ${campaign} and ispresent(referrer_host)`;
	const signup = `stream = "${STREAMS.conversions}" and event = "${CONVERSION_EVENTS.userCreated}" and landing_path = "/article-to-epub" and ${campaign}`;
	const purchase = `stream = "${STREAMS.subscriptions}" and (event = "${SUBSCRIPTION_EVENTS.chargeSucceeded}" or (event in ["${SUBSCRIPTION_EVENTS.checkoutCompleted}","${SUBSCRIPTION_EVENTS.resubscribeCompleted}"] and paid_now = true))`;
	widgets.push(
		logWidget({
			region,
			title: "Meta EPUB 01 — first visitors and utility use by creative",
			logGroupNames: analyticsSource,
			query: [
				`filter (${landing}) or (stream = "${STREAMS.analytics}" and ((event = "${ANALYTICS_EVENTS.click}" and utm_content in ["try-epub","try-epub-book"]) or event in ["${ANALYTICS_EVENTS.epubReady}","${ANALYTICS_EVENTS.epubBookStarted}","${ANALYTICS_EVENTS.epubDownloaded}","${ANALYTICS_EVENTS.epubBookDownloaded}"]))`,
				...exclude,
				"| filter ispresent(visitor_id)",
				`| stats earliest(if(event = "${ANALYTICS_EVENTS.pageview}", utm_content, no_creative)) as creative,`,
				`max(if(event = "${ANALYTICS_EVENTS.click}", 1, 0)) as submitted,`,
				`max(if(event = "${ANALYTICS_EVENTS.epubReady}", 1, 0)) as ready,`,
				`max(if(event = "${ANALYTICS_EVENTS.epubBookStarted}", 1, 0)) as book_started,`,
				`max(if(event = "${ANALYTICS_EVENTS.epubDownloaded}", 1, 0)) as downloaded,`,
				`max(if(event = "${ANALYTICS_EVENTS.epubBookDownloaded}", 1, 0)) as book_downloaded by visitor_id`,
				"| filter ispresent(creative)",
				"| stats count(*) as visitors, sum(submitted) as submissions, sum(ready) as singles_ready, sum(book_started) as books_started, sum(downloaded) as singles_downloaded, sum(book_downloaded) as books_downloaded, sum(downloaded + book_downloaded > 0) as downloaders by creative",
			].join(" "),
			x: 0, y: 366, width: 12, height: 8,
			view: "table",
		}),
		logWidget({
			region,
			title: "Meta EPUB 01 — visitors who registered, activated or paid by creative",
			logGroupNames: analyticsSource,
			// The signup carries both ids. Join charges and activation to its
			// account before combining those outcomes with its landing browser.
			query: [
				`filter (${landing}) or (${signup}) or (stream = "${STREAMS.analytics}" and event = "${ANALYTICS_EVENTS.activationThresholdReached}") or (${purchase})`,
				...exclude,
				"| stats sortsFirst(visitor_id) as browser_id,",
				`sortsFirst(if(event = "${ANALYTICS_EVENTS.pageview}", utm_content, no_creative)) as ad,`,
				`max(if(event = "${CONVERSION_EVENTS.userCreated}", 1, 0)) as registered,`,
				`max(if(event = "${ANALYTICS_EVENTS.activationThresholdReached}", 1, 0)) as activated,`,
				`max(if(stream = "${STREAMS.subscriptions}", 1, 0)) as purchased by coalesce(user_id, visitor_id) as identity_key`,
				"| filter ispresent(browser_id)",
				"| stats sortsFirst(ad) as creative, max(registered) as signed_up, max(registered * activated) as active, max(registered * purchased) as paid by browser_id",
				"| filter ispresent(creative)",
				"| stats count(*) as visitors, sum(signed_up) as registrations, sum(active) as activated_visitors, sum(paid) as paying_visitors by creative",
			].join(" "),
			x: 12, y: 366, width: 12, height: 8,
			view: "table",
		}),
	);

	return { widgets };
}

import { PARSE_ERROR_STREAM } from "@packages/infra-components";

/**
 * Single source of truth for log stream names. Every analytics-style log line
 * carries a `stream` field with one of these values; the dashboards filter on
 * it via `filter stream = "<name>"`. The same import is used by emitters
 * (analytics middleware, conversion emitter, subscription handlers) so a
 * rename here surfaces as a TypeScript error at every call site.
 */
export const STREAMS = {
	analytics: "analytics",
	conversions: "conversions",
	parseErrors: PARSE_ERROR_STREAM,
	subscriptions: "subscriptions",
} as const;

export const ANALYTICS_EVENTS = {
	pageview: "pageview",
	click: "click",
	emailClick: "email_click",
	importUploaded: "import_uploaded",
	importFromUrlAcquired: "import_from_url_acquired",
	importCommitted: "import_committed",
	articleRead: "article_read",
	summaryToggled: "summary_toggled",
	highlightCreated: "highlight_created",
	highlightDeleted: "highlight_deleted",
	highlightNoteSaved: "highlight_note_saved",
	highlightOpened: "highlight_opened",
	highlightCopied: "highlight_copied",
	highlightShared: "highlight_shared",
	viewHighlight: "view_highlight",
	viewHighlightsHandedOver: "view_highlights_handed_over",
	viewHighlightsClaimed: "view_highlights_claimed",
	viewOpened: "view_opened",
	viewCrawlLimited: "view_crawl_limited",
	viewSaveIntent: "view_save_intent",
	viewEndCtaShown: "view_end_cta_shown",
	signupAttempted: "signup_attempted",
	mcpToolCalled: "mcp_tool_called",
	oauthTokenIssued: "oauth_token_issued",
	oauthTokenRefused: "oauth_token_refused",
	saveRefused: "save_refused",
	pageDepth: "page_depth",
	plansPageViewed: "plans_page_viewed",
	activationThresholdReached: "activation_threshold_reached",
	keepOfferShown: "keep_offer_shown",
	keepOfferClicked: "keep_offer_clicked",
	queueDigestUnsubscribed: "queue_digest_unsubscribed",
	mcpRequestRefused: "mcp_request_refused",
	mcpSessionInitialized: "mcp_session_initialized",
	mcpToolsListed: "mcp_tools_listed",
	oauthTokenRevoked: "oauth_token_revoked",
	epubReady: "epub_ready",
	epubDownloaded: "epub_downloaded",
	epubImagesOverBudget: "epub_images_over_budget",
	epubBookStarted: "epub_book_started",
	epubBookDownloaded: "epub_book_downloaded",
	epubSent: "epub_sent",
	epubFormStep: "epub_form_step",
	epubRefused: "epub_refused",
	epubFailed: "epub_failed",
} as const;

export const KEEP_OFFER_SURFACES = {
	readlistPanel: "readlist-panel",
} as const;

export type KeepOfferSurface = (typeof KEEP_OFFER_SURFACES)[keyof typeof KEEP_OFFER_SURFACES];

export const PLANS_PAGE_TERMS = {
	trialPreserved: "trial_preserved",
	chargeToday: "charge_today",
} as const;

export type PlansPageTerms = (typeof PLANS_PAGE_TERMS)[keyof typeof PLANS_PAGE_TERMS];

export const QUEUE_DIGEST_UNSUBSCRIBE_METHODS = {
	oneClick: "one-click",
	page: "page",
} as const;

export type QueueDigestUnsubscribeMethod =
	(typeof QUEUE_DIGEST_UNSUBSCRIBE_METHODS)[keyof typeof QUEUE_DIGEST_UNSUBSCRIBE_METHODS];

const QUEUE_DIGEST_KINDS = ["regular", "pay", "starter"] as const;

export type QueueDigestKind = (typeof QUEUE_DIGEST_KINDS)[number];

export const UNSUBSCRIBE_SOURCES = [...QUEUE_DIGEST_KINDS, "trial-day3", "trial-day7", "trial-feedback", "welcome-connector"] as const;

export type UnsubscribeSource = (typeof UNSUBSCRIBE_SOURCES)[number];

/**
 * How a reader left the page the depth was measured on. `navigated_onward`
 * means they clicked through to another Readplace page, so the depth they
 * reached is where they stopped reading, not where they gave up.
 */
export const PAGE_EXIT_KINDS = {
	leftSite: "left_site",
	navigatedOnward: "navigated_onward",
} as const;

export type PageExitKind = (typeof PAGE_EXIT_KINDS)[keyof typeof PAGE_EXIT_KINDS];

export const EPUB_FORM_STEPS = ["focus", "paste", "invalid", "submit"] as const;

export type EpubFormStep = (typeof EPUB_FORM_STEPS)[number];

export const OAUTH_TOKEN_GRANT_TYPES = {
	refreshToken: "refresh_token",
	authorizationCode: "authorization_code",
	other: "other",
} as const;

export type OAuthTokenGrantType =
	(typeof OAUTH_TOKEN_GRANT_TYPES)[keyof typeof OAUTH_TOKEN_GRANT_TYPES];

export const OAUTH_TOKEN_REFUSAL_REASONS = {
	rateLimited: "rate_limited",
	rejected: "rejected",
} as const;

export type OAuthTokenRefusalReason =
	(typeof OAUTH_TOKEN_REFUSAL_REASONS)[keyof typeof OAUTH_TOKEN_REFUSAL_REASONS];

export const OAUTH_TOKEN_REVOCATION_OUTCOMES = {
	revoked: "revoked",
	notFound: "not_found",
} as const;

export type OAuthTokenRevocationOutcome =
	(typeof OAUTH_TOKEN_REVOCATION_OUTCOMES)[keyof typeof OAUTH_TOKEN_REVOCATION_OUTCOMES];

export const OAUTH_TOKEN_KINDS = {
	refresh: "refresh",
	access: "access",
	unknown: "unknown",
} as const;

export type OAuthTokenKind = (typeof OAUTH_TOKEN_KINDS)[keyof typeof OAUTH_TOKEN_KINDS];

export const UNKNOWN_OAUTH_CLIENT = "unknown";

export const MCP_REQUEST_REFUSAL_REASONS = {
	missingBearer: "missing_bearer",
	invalidToken: "invalid_token",
	unsupportedProtocolVersion: "unsupported_protocol_version",
	parseError: "parse_error",
} as const;

export type McpRequestRefusalReason =
	(typeof MCP_REQUEST_REFUSAL_REASONS)[keyof typeof MCP_REQUEST_REFUSAL_REASONS];

export const MCP_UA_CLIENTS = {
	openai: "openai",
	codex: "codex",
	claude: "claude",
	other: "other",
} as const;

export type McpUaClient = (typeof MCP_UA_CLIENTS)[keyof typeof MCP_UA_CLIENTS];

export const MALFORMED_PROTOCOL_VERSION = "malformed";

export const SIGNUP_OUTCOMES = {
	created: "created",
	disposableEmail: "disposable_email",
	invalidInput: "invalid_input",
	duplicateEmail: "duplicate_email",
	tooFast: "too_fast",
	signedIn: "signed_in",
	allowanceSpent: "allowance_spent",
} as const;

export type SignupOutcome = (typeof SIGNUP_OUTCOMES)[keyof typeof SIGNUP_OUTCOMES];

/**
 * Dimensions of the `view_save_intent` event. Each is the single source of
 * truth shared by emitters (the save surfaces) and the dashboard widgets that
 * slice the save funnel, so a value rename surfaces as a TypeScript error at
 * every call site rather than silently splitting a metric in two.
 */
export const SAVE_SURFACES = {
	readerView: "reader_view",
	readerViewEnd: "reader_view_end",
	homepageHero: "homepage_hero",
	embed: "embed",
	webmcp: "webmcp",
	unknown: "unknown",
	readlistSaveBar: "queue_save_bar",
	extension: "extension",
	mcp: "mcp",
} as const;

export const SAVE_SURFACE_QUERY = "save_surface";

export const SAVE_CLIENTS = {
	web: "web",
	iosApp: "ios_app",
	androidApp: "android_app",
	chromeExtension: "chrome_extension",
	firefoxExtension: "firefox_extension",
	mcp: "mcp",
} as const;

export const MCP_TOOL_OUTCOMES = {
	ok: "ok",
	error: "error",
	paywalled: "paywalled",
	accessCheckFailed: "access_check_failed",
	unknownTool: "unknown_tool",
	invalidParams: "invalid_params",
	dailyLimit: "daily_limit",
} as const;

export type McpToolOutcome =
	(typeof MCP_TOOL_OUTCOMES)[keyof typeof MCP_TOOL_OUTCOMES];

export const UNKNOWN_MCP_TOOL = "(unknown)";

export const SAVE_OUTCOMES = {
	saved: "saved",
	promptedToSignUp: "prompted_to_sign_up",
	error: "error",
} as const;

export const SAVE_REFUSAL_CODES = {
	unauthenticated: "unauthenticated",
	locked: "locked",
	notSiren: "not_siren",
	invalidManifest: "invalid_manifest",
	tooManyPages: "too_many_pages",
	tooLarge: "too_large",
	rateLimited: "rate_limited",
	dailySaveLimit: "daily_save_limit",
	paidFeatureRefused: "paid_feature_refused",
	other: "other",
} as const;

export type SaveRefusalCode =
	(typeof SAVE_REFUSAL_CODES)[keyof typeof SAVE_REFUSAL_CODES];

export const CONTENT_CLASSES = {
	own: "own",
	thirdParty: "third_party",
} as const;

export type SaveSurface = (typeof SAVE_SURFACES)[keyof typeof SAVE_SURFACES];
export type SaveClient = (typeof SAVE_CLIENTS)[keyof typeof SAVE_CLIENTS];
export type SaveOutcome = (typeof SAVE_OUTCOMES)[keyof typeof SAVE_OUTCOMES];

export const SAVE_LINK_SURFACES = [
	SAVE_SURFACES.readerView,
	SAVE_SURFACES.readerViewEnd,
	SAVE_SURFACES.homepageHero,
	SAVE_SURFACES.embed,
	SAVE_SURFACES.webmcp,
] as const satisfies readonly SaveSurface[];

/**
 * `utm_medium` value stamped on every in-site link and action button so a click
 * can be counted without an extra request or a client-side beacon. The analytics
 * middleware emits a `click` event for any request carrying it (GET, HTMX-boosted,
 * or POST) and keeps it out of `pageview` so acquisition dashboards — which group
 * by the real `utm_source` (hackernews, newsletter, …) — are not diluted by
 * internal navigation. Imported by both the link-tagging helper (producer) and
 * the analytics middleware (consumer) so the two never drift.
 */
export const INTERNAL_CLICK_MEDIUM = "internal";

export const EMAIL_CLICK_MEDIUM = "email";

import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { MAX_HTML_BYTES, MAX_PDF_BYTES } from "@packages/crawl-article";
import {
	MAX_BULK_PAGE_CONTENT_BYTES,
	MAX_PAGES_PER_BULK_SAVE,
	MAX_UPLOAD_CONTENT_BYTES,
	MAX_UPLOAD_REQUEST_BYTES,
} from "@packages/domain/article";
import { READLIST_LABEL_MAX_LENGTH, READLIST_MAX_PER_USER, READLIST_PINNED_MAX } from "@packages/domain/readlist";
import { SAMPLE_TEXT } from "@packages/api-samples";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { readerTranslator } from "@packages/translations/reader-locale";
import { ADVERTISED_CLIENTS, clientCategoryOfGroup } from "@packages/supported-clients";
import { MARKDOWN_MEDIA_TYPE, render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import { ACTIVE_TTL_SECONDS, IDLE_TTL_SECONDS } from "../../../providers/oauth/dynamodb-oauth-clients";
import { AGENT_SCOPES_SUPPORTED } from "../../agent-auth";
import type { ArticleEntityProperties } from "../../api/article-siren";
import type { CollectionProperties, SearchFieldName } from "../../api/collection-siren";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { REFRESH_TOKEN_LIFETIME_SECONDS } from "../../oauth/oauth.routes";
import type { ArticleFrontmatter } from "../../shared/article-markdown/article-markdown";
import { megabytesLabel } from "../../shared/bytes-to-mb";

import { DEVELOPERS_STYLES } from "./developers.styles";

const { t } = readerTranslator(hutchIntegrations);

const DEVELOPERS_TEMPLATE = readFileSync(join(__dirname, "developers.template.html"), "utf-8");

const ORIGIN = "https://readplace.com";
const CANONICAL_URL = `${ORIGIN}/developers`;

const DEVELOPERS_TITLE = "Build on the Readplace API";

const DEVELOPERS_DESCRIPTION =
	"Register an OAuth client, discover the Siren API from one URL, then save, list, read and file a reader's articles.";

export const SampleLanguageSchema = z.enum(["http", "typescript", "swift"]);
export type SampleLanguage = z.infer<typeof SampleLanguageSchema>;
export const DEFAULT_SAMPLE_LANGUAGE: SampleLanguage = "http";

const LANGUAGE_TABS = [
	{ key: "http", label: "HTTP", path: "/developers" },
	{ key: "typescript", label: "TypeScript", path: "/developers?l=typescript" },
	{ key: "swift", label: "Swift", path: "/developers?l=swift" },
] as const satisfies readonly { key: SampleLanguage; label: string; path: string }[];

const DEVELOPERS_SCRIPT = `<script src="/client-dist/developers.client.js" defer></script>`;

function languageTabs(language: SampleLanguage) {
	return LANGUAGE_TABS.map((tab) => ({
		key: tab.key,
		label: tab.label,
		current: tab.key === language,
		href: withInternalTracking(tab.path, { source: "developers", content: `samples-${tab.key}` }),
	}));
}

function sampleVariants(language: SampleLanguage) {
	if (language === "http") {
		return { language, label: "HTTP", discovery: undefined, saveArticle: undefined };
	}
	const tab = LANGUAGE_TABS.find((candidate) => candidate.key === language);
	assert(tab, `no tab for the ${language} samples`);
	return {
		language,
		label: tab.label,
		discovery: SAMPLE_TEXT[language].discover,
		saveArticle: SAMPLE_TEXT[language].saveArticle,
	};
}

const CONTENT_CAPTURE_CLIENTS = ADVERTISED_CLIENTS.flatMap((client) =>
	clientCategoryOfGroup(client.group) === "contentCapture" ? [client.displayName] : [],
);

const COLLECTION_PROPERTY_DOCS = {
	tabs: "the To Read and Read tabs, each a <code>{label, rel, href}</code>. The tab you're on has the rel <code>current</code>. A listing holds one tab only, so walk both to see everything.",
	pages:
		"one <code>{label, rel, href}</code> per page, where the page you're on has the rel <code>current</code>, every earlier page <code>prev</code> and every later page <code>next</code>. An empty tab lists page 1 as <code>current</code>. The <code>next</code> and <code>prev</code> links step one page at a time, and the <code>self</code> link is the page you're on.",
	readlists:
		"All and each named readlist, each a <code>{label, rel, href, pinned}</code>. Follow an href to open that readlist, or send it in a save's <code>readlists</code> field. For Readplace's own apps only, the <code>current</code> entry may also carry <code>preferences</code> on a named readlist or <code>integrations</code> on All, each a <code>{label, href}</code> to a signed-in settings page. Show that control only when it's there, and never build its URL yourself.",
	total: "a <code>{label}</code> to show the reader, not a number to compute with.",
	sort: "one <code>{label, rel, order, href}</code> per order, where the order you're on has the rel <code>current</code>. Follow an href to change the order.",
	browseReadlists: "Ordered browsing destinations. Each carries a label and href. Permanent lists also carry a description. The home link opens Hand Picked, or the reader's chosen home when the request sends X-Readplace-Home-Readlist: 1. The entry with rel current is the readlist this page lists. For Readplace's own apps only, that <code>current</code> entry may also carry <code>preferences</code> on a named readlist, <code>integrations</code> on All or Hand Picked, and <code>createReadlist</code> while the reader has no named readlist and their plan includes a readlist's purpose, each a <code>{label, href}</code>. Read them from the <code>current</code> entry only. Each may be absent, so show its control only when it's there, and follow its href as sent.",
	pageSize: "presentation. The server picks the page size.",
	appearance: "presentation.",
	warning: "appears only on a <code>422</code> answer to <code>save-article</code>.",
	messages: "on a listing, these are only for Readplace's own apps.",
	hint: "for Readplace's own apps only, on the Hand Picked collection: a <code>{text, link: {label, href}}</code> note the app shows with its link. Skip it.",
	findArticles:
		"present on a <code>find-articles</code> answer that searches or filters. <code>clear</code> is a <code>{title, href}</code> to the whole tab, <code>clearSearch</code> and <code>clearFilters</code> drop only the text or only the choices, and <code>noMatches</code> carries a <code>{title}</code> when the tab holds articles but none match.",
} satisfies Record<keyof CollectionProperties, string>;

const findArticlesFieldDocs = () => ({
	q: t("developers.findArticlesQ"),
	time: "one or more reading times, from the field's <code>options</code>. An article matches any one you send.",
	saved: "one or more saved dates, from the field's <code>options</code>. An article matches any one you send.",
});

const SEARCH_FIELD_DOCS = {
	status: "<code>unread</code> or <code>read</code>. Without it, <code>search</code> lists unread articles.",
	order:
		"<code>asc</code> or <code>desc</code>. Unread articles sort by when they were saved and read ones by when they were read. Without it, the newest come first.",
	page: "1 or more.",
	url: "keeps only the article saved under that URL, if it's on the page you asked for. <code>total</code> and <code>pages</code> then count only that match, so the answer has one page and no <code>next</code>.",
} satisfies Record<SearchFieldName, string>;

const articlePropertyDocs = () => ({
	id: "the article's id.",
	url: "the article's URL. When the saved link redirected, it's the destination.",
	title: "what to show.",
	siteName: "what to show.",
	excerpt: t("developers.articleExcerpt"),
	imageUrl: "an image URL, or <code>null</code>.",
	readTime:
		"<code>{value, label}</code>, where <code>value</code> is the minutes as a string and <code>label</code> is display text such as <code>5 min read</code>. On an article with audio, the minutes are its listening time and <code>label</code> reads like <code>12 min listen</code>. It's <code>null</code> when Readplace has no word count for an article without audio.",
	sectionCount: "present on an uploaded EPUB book: how many sections it has.",
	status: "<code>unread</code> or <code>read</code>.",
	isRead: "the same fact as <code>status</code>, as a boolean.",
	savedAt: "an ISO 8601 UTC timestamp.",
	readAt: "an ISO 8601 UTC timestamp, or <code>null</code> until the article is read.",
	publishedOn:
		"the date the source published the article, as <code>YYYY-MM-DD</code>, or <code>null</code> when Readplace doesn't know it.",
	needsBrowserCapture:
		"<code>true</code> when the site blocked Readplace's fetch, so a capture from the reader's browser through <code>save-content</code> would get the article.",
	contentState:
		"<code>available</code>, <code>processing</code> or <code>unavailable</code>: whether the article has readable content, is still being prepared, or ended without any.",
	contentVersion:
		"changes when the article's content, metadata, crawl outcome or summary changes. Fetch the document again when it does. A highlight or its note doesn't change it.",
	mediaKind:
		'the kind of an uploaded file, such as <code>"book"</code> or <code>"audio"</code>; <code>null</code> for a saved link.',
	durationSeconds: "the length in seconds of an uploaded audio file the reader owns; <code>null</code> otherwise.",
	processing:
		"present only while Readplace is still working on the article. <code>label</code> is display text, <code>estimate</code> is an optional time left, an object whose <code>kind</code> is <code>quiet</code>, with <code>seconds</code> left and <code>revealInSeconds</code> before a countdown is worth showing, <code>counting</code>, with <code>seconds</code> left, or <code>almost-there</code>, with nothing more. <code>refresh</code> gives the <code>href</code> to fetch after <code>afterSeconds</code> for the article's next version. When the next version has no <code>processing</code>, the work has settled or Readplace has stopped waiting, and a <code>messages</code> warning may say why.",
	messages: "server-authored messages to show the reader, present only when there are any; see Save links and pages.",
	kindLabel:
		"display text for an uploaded file's kind and length, such as <code>Book · 12 chapters · 3 h read</code>. Present only when <code>mediaKind</code> isn't <code>null</code>; show it in place of <code>readTime</code>'s label.",
	suggestion: "display text, present only on an article Readplace suggested rather than one the reader saved.",
	via: "present only on an article that reached the reader by email. <code>label</code> is display text such as <code>From the email \"Fwd: New Local Stories\"</code>, <code>From an email</code> when Readplace holds no subject for it, or <code>via The Weekly</code> on an article saved before Readplace kept the link to its email. A label that names a subject holds the whole of it, so cut it yourself when you show it on one line. <code>sender</code>, present only for a recognised newsletter, is <code>{name, address}</code>: show it only when the reader asks for it. The email itself, when it can be opened, is the article's <code>source-email</code> link.",
}) satisfies Record<keyof ArticleEntityProperties, string>;

const FRONTMATTER_DOCS = {
	title: "the article's title.",
	source: "the article's URL.",
	site: "the article's site.",
	description: "when Readplace has it.",
	words: "when Readplace has it.",
	created: "when the reader saved it.",
	published: "the date the source published the article, as <code>YYYY-MM-DD</code>, when Readplace knows it.",
	readplace_id: "the article's id in Readplace.",
	readplace_url: "a link to the article in Readplace. Treat the link as opaque.",
	readplace_status: "the article's status.",
	readplace_read_at: "once it's read.",
	readplace_read_time: "in minutes, when known.",
	readplace_readlists: "the labels of the readlists that hold it.",
	readplace_content_status:
		"<code>processing</code>, <code>ready</code>, <code>failed</code> or <code>not-an-article</code>.",
	readplace_summary_status:
		"while the content is processing or ready: <code>pending</code>, <code>ready</code>, <code>failed</code> or <code>skipped</code>.",
	readplace_summary: "appears once the summary is ready.",
} satisfies Record<keyof ArticleFrontmatter, string>;

function documented(docs: Record<string, string>): { name: string; description: string }[] {
	return Object.entries(docs).map(([name, description]) => ({
		name,
		description,
	}));
}

const SECONDS_PER_HOUR = 60 * 60;
const SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR;

export function DevelopersPage(input: { language: SampleLanguage }): PageBody {
	return {
		seo: {
			title: `${DEVELOPERS_TITLE} — Readplace`,
			description: DEVELOPERS_DESCRIPTION,
			canonicalUrl: CANONICAL_URL,
			robots: "noindex",
			structuredData: [
				{
					"@context": "https://schema.org",
					"@type": "WebPage",
					"@id": CANONICAL_URL,
					name: DEVELOPERS_TITLE,
					url: CANONICAL_URL,
					description: DEVELOPERS_DESCRIPTION,
					isPartOf: { "@type": "WebSite", name: "Readplace", url: ORIGIN },
					about: { "@id": `${ORIGIN}/#app` },
				},
			],
		},
		styles: DEVELOPERS_STYLES,
		bodyClass: "page-developers",
		scripts: DEVELOPERS_SCRIPT,
		content: {
			html: render(DEVELOPERS_TEMPLATE, {
				languageTabs: languageTabs(input.language),
				variants: sampleVariants(input.language),
				sirenMediaType: SIREN_MEDIA_TYPE,
				markdownMediaType: MARKDOWN_MEDIA_TYPE,
				scopeLabel: AGENT_SCOPES_SUPPORTED[0],
				contentCaptureClients: CONTENT_CAPTURE_CLIENTS,
				idleRegistrationHours: IDLE_TTL_SECONDS / SECONDS_PER_HOUR,
				activeRegistrationDays: ACTIVE_TTL_SECONDS / SECONDS_PER_DAY,
				refreshTokenDays: REFRESH_TOKEN_LIFETIME_SECONDS / SECONDS_PER_DAY,
				readlistLimit: READLIST_MAX_PER_USER,
				readlistNameLimit: READLIST_LABEL_MAX_LENGTH,
				readlistPinLimit: READLIST_PINNED_MAX,
				inlineFileLimit: megabytesLabel(MAX_UPLOAD_CONTENT_BYTES),
				requestLimit: megabytesLabel(MAX_UPLOAD_REQUEST_BYTES),
				bulkPageCount: MAX_PAGES_PER_BULK_SAVE,
				bulkPageLimit: megabytesLabel(MAX_BULK_PAGE_CONTENT_BYTES),
				pdfUploadLimit: MAX_PDF_BYTES.label,
				htmlUploadLimit: MAX_HTML_BYTES.label,
				collectionProperties: documented(COLLECTION_PROPERTY_DOCS),
				searchFields: documented(SEARCH_FIELD_DOCS),
				findArticlesFields: documented(findArticlesFieldDocs()),
				articleProperties: documented(articlePropertyDocs()),
				frontmatterKeys: documented(FRONTMATTER_DOCS),
			}),
		},
	};
}

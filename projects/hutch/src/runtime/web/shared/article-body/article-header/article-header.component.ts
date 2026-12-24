import { createHash } from "node:crypto";
import { currentReaderLocale } from "@packages/translations/reader-locale";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Handlebars from "handlebars";
import {
	type ArticleDestinationUrl,
	type DisplayableReadTime,
	isPrivateItemUrl,
	type SiteLabel,
} from "@packages/domain/article";
import type { ReadlistSlug } from "@packages/domain/readlist";
import { render, withInternalTracking } from "@packages/web-shell";
import { type LocalTime, toCalendarDate } from "@packages/web-shell/local-time.format";
import { renderSourceEmailPanel } from "../../source-email-panel/source-email-panel.component";
import { type ReaderProvenance, type SourceEmail, provenanceLabel, provenanceTitle } from "./provenance-label";

function readHeaderTemplate(name: string): string {
	return readFileSync(join(__dirname, name), "utf-8");
}

const TEMPLATE = readHeaderTemplate("article-header.template.html");
const TITLE_TEMPLATE = readHeaderTemplate("article-header-title.template.html");
const TAGS_TEMPLATE = readHeaderTemplate("article-header-tags.template.html");
const META_TEMPLATE = readHeaderTemplate("article-header-meta.template.html");

const PROVENANCE_SENDER_POPOVER_ID = "article-provenance-sender";
const SOURCE_EMAIL_PANEL_ID = "article-source-email";

export interface ReaderReadlistTags {
	unassignUrl: string;
	returnTo: string;
	tags: readonly { slug: ReadlistSlug; label: string }[];
}

export interface ArticleHeaderInput {
	title: string;
	siteName: SiteLabel;
	readTime: DisplayableReadTime | undefined;
	url: ArticleDestinationUrl;
	/** Required-undefined rather than optional: every call site has to decide whether it can supply the tag instead
	 * of dropping it by omission. */
	provenance: ReaderProvenance | undefined;
	readlistTags: ReaderReadlistTags | undefined;
	saved: LocalTime | undefined;
	publishedOn: string | undefined;
	factsDisclosureFor: string | undefined;
}

type ArticleHeaderMetadataInput = Omit<ArticleHeaderInput, "readlistTags">;

function renderTitle(input: { title: string; oob: boolean }): string {
	return render(TITLE_TEMPLATE, input);
}

function renderTags(input: { readlistTags: ReaderReadlistTags | undefined; oob: boolean }): string {
	return render(TAGS_TEMPLATE, input);
}

function factsDisclosureKey(articleUrl: string): string {
	return createHash("sha256").update(articleUrl).digest("hex").slice(0, 16);
}

function sourceEmailUrl(sourceEmail: SourceEmail): string {
	return withInternalTracking(sourceEmail.href, { source: "reader", content: "open-source-email" });
}

function renderSourceEmail(provenance: ReaderProvenance | undefined): string {
	const sourceEmail = provenance === undefined ? undefined : provenanceLabel(provenance)?.sourceEmail;
	if (sourceEmail === undefined) return "";
	return renderSourceEmailPanel({ id: SOURCE_EMAIL_PANEL_ID, sourceEmail, openUrl: sourceEmailUrl(sourceEmail) });
}

function renderMeta(input: ArticleHeaderMetadataInput, oob: boolean): string {
	const provenance = input.provenance === undefined ? undefined : provenanceLabel(input.provenance);
	const published = input.publishedOn === undefined ? undefined : toCalendarDate({ date: input.publishedOn, locale: currentReaderLocale() });
	const hasOrigin = !isPrivateItemUrl(input.url);
	const collapsibleFacts = [published, input.saved, provenance, hasOrigin].filter(Boolean);
	return render(META_TEMPLATE, {
		siteName: input.siteName,
		readTimeLabel: input.readTime?.label ?? "",
		readTimeEmptyClass: input.readTime ? "" : " article-body__read-time--empty",
		url: input.url,
		hasOrigin,
		provenanceLabel: provenance?.label,
		provenanceIconSvg: provenance?.iconSvg,
		provenanceTitle: provenance === undefined ? undefined : provenanceTitle(provenance),
		provenanceSender: provenance?.sender,
		sourceEmailUrl: provenance?.sourceEmail === undefined ? undefined : sourceEmailUrl(provenance.sourceEmail),
		sourceEmailPanelId: SOURCE_EMAIL_PANEL_ID,
		provenanceFallbackClass: provenance?.sender === undefined ? "" : " sender-popover__fallback",
		provenancePopoverId: PROVENANCE_SENDER_POPOVER_ID,
		saved: input.saved,
		published,
		hasMoreFacts: input.factsDisclosureFor !== undefined && collapsibleFacts.length >= 2,
		factsDisclosureKey:
			input.factsDisclosureFor === undefined ? undefined : factsDisclosureKey(input.factsDisclosureFor),
		oob,
	});
}

export function renderArticleHeader(input: ArticleHeaderInput): string {
	return render(TEMPLATE, {
		titleHtml: renderTitle({ title: input.title, oob: false }),
		tagsHtml: renderTags({ readlistTags: input.readlistTags, oob: false }),
		metaHtml: renderMeta(input, false),
		sourceEmailPanelHtml: renderSourceEmail(input.provenance),
	});
}

export function renderArticleHeaderMetadataOob(input: ArticleHeaderMetadataInput): string {
	return renderTitle({ title: input.title, oob: true }) + renderMeta(input, true);
}

export function renderReaderReadlistTagsOob(readlistTags: ReaderReadlistTags | undefined): string {
	return renderTags({ readlistTags, oob: true });
}

/**
 * `<title>` OOB fragment. htmx matches by id, so the live <title> in the page
 * <head> carries `id="document-title"` and we emit a same-id replacement here.
 * Format is owned by the caller (e.g. "Foo — Readplace Reader" vs "Foo | Reader
 * View") so each reader keeps its existing tab title shape.
 */
export function renderDocumentTitleOob(documentTitle: string): string {
	return `<title id="document-title" hx-swap-oob="outerHTML">${Handlebars.Utils.escapeExpression(documentTitle)}</title>`;
}

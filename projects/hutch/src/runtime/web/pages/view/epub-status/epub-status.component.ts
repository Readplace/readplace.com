import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render, withInternalTracking } from "@packages/web-shell";
import { ARTICLE_TO_EPUB_CONTENT, EPUB_SAMPLE } from "../../landing-pages/article-to-epub.content";
import { articleEpubHref } from "../../../shared/epub/epub-link";
import { retryWaitFor, VIEW_CRAWL_LIMIT_SOURCE } from "../view-crawl-limit.component";
import { viewPathFor } from "../view-path";

const TEMPLATE = readFileSync(join(__dirname, "epub-status.template.html"), "utf-8");

const { t } = readerTranslator(hutchReader);

export const EPUB_STATUS_FORMS = ["hero", "close", "sample"] as const;

export type EpubStatusForm = (typeof EPUB_STATUS_FORMS)[number];

const BUTTON_CLASS = {
	hero: "btn--on-dark",
	close: "btn--primary",
	sample: "btn--on-dark-ghost",
} satisfies Record<EpubStatusForm, string>;

const SUBMIT = {
	hero: ARTICLE_TO_EPUB_CONTENT.primaryAction,
	close: ARTICLE_TO_EPUB_CONTENT.primaryAction,
	sample: EPUB_SAMPLE,
} satisfies Record<EpubStatusForm, { key: string; label: string }>;

export type EpubStatusRefusal = "invalid" | "failed" | "no-text" | "signed-in-limit" | "daily-save-limit";

export type EpubStatus =
	| { kind: "pending"; pollUrl: string; waitingFor: "text" | "summary" }
	| { kind: "ready"; articleUrl: string }
	| { kind: "crawl-limit"; retryAfterSeconds: number }
	| { kind: "refused"; refusal: EpubStatusRefusal; message: string; detail: string | undefined; readerArticleUrl: string | undefined };

function sourceFor(form: EpubStatusForm): string {
	return `lp-article-to-epub-${form}`;
}

function readerHrefFor(input: { form: EpubStatusForm; articleUrl: string | undefined }): string | undefined {
	if (input.articleUrl === undefined) return undefined;
	return withInternalTracking(viewPathFor(input.articleUrl), { source: sourceFor(input.form), content: "open-reader" });
}

function readingThePage() {
	return { preparing: true, message: t("articleToEpub.status.reading"), detail: t("articleToEpub.status.readingDetail") };
}

function viewModelOf(form: EpubStatusForm, status: EpubStatus): object {
	switch (status.kind) {
		case "pending":
			return status.waitingFor === "text"
				? { state: "pending", pollUrl: status.pollUrl, ...readingThePage() }
				: { state: "pending", pollUrl: status.pollUrl, preparing: true, message: t("articleToEpub.status.preparing") };
		case "ready":
			return {
				state: "ready",
				message: t("articleToEpub.status.ready"),
				readerHref: readerHrefFor({ form, articleUrl: status.articleUrl }),
				downloadHref: articleEpubHref({ articleUrl: status.articleUrl, utmSource: sourceFor(form), appClient: undefined }),
			};
		case "crawl-limit":
			return {
				state: "limit",
				message: t("view.crawlLimit.title"),
				detail: t("view.crawlLimit.body"),
				limit: {
					signupHref: withInternalTracking("/signup", { source: VIEW_CRAWL_LIMIT_SOURCE, content: "signup" }),
					loginHref: withInternalTracking("/login", { source: VIEW_CRAWL_LIMIT_SOURCE, content: "login" }),
					wait: retryWaitFor(status.retryAfterSeconds),
				},
			};
		case "refused":
			return {
				state: status.refusal,
				message: status.message,
				detail: status.detail,
				readerHref: readerHrefFor({ form, articleUrl: status.readerArticleUrl }),
			};
	}
}

interface EpubStatusNotice {
	noticeId: string;
	preserveNotice: boolean;
	dailySaveNoticeHtml: string | undefined;
}

function renderFragment(input: EpubStatusNotice & { form: EpubStatusForm; viewModel: object }): string {
	return render(TEMPLATE, {
		form: input.form,
		noticeId: input.noticeId,
		preserveNotice: input.preserveNotice,
		dailySaveNoticeHtml: input.dailySaveNoticeHtml,
		buttonClass: BUTTON_CLASS[input.form],
		submitKey: SUBMIT[input.form].key,
		submitLabel: SUBMIT[input.form].label,
		...input.viewModel,
	});
}

export function renderEpubStatus(input: EpubStatusNotice & { form: EpubStatusForm; status: EpubStatus }): string {
	return renderFragment({ ...input, viewModel: viewModelOf(input.form, input.status) });
}

export function renderEpubFormFragments(form: EpubStatusForm): { startingHtml: string; failedHtml: string } {
	const withoutNotice = { form, noticeId: "", preserveNotice: false, dailySaveNoticeHtml: undefined };
	return {
		startingHtml: renderFragment({ ...withoutNotice, viewModel: { state: "starting", ...readingThePage() } }),
		failedHtml: renderFragment({ ...withoutNotice, viewModel: { state: "unanswered", message: t("articleToEpub.status.unanswered") } }),
	};
}
